import { and, asc, eq, isNull, sessions, users } from '@codro/db';
import {
  createUserRequestSchema,
  updateUserRequestSchema,
  uuidParamSchema,
} from '@codro/shared';
import type { Hono } from 'hono';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { jsonError, parseJsonBody, toSafeUser } from '../lib/http.ts';
import { hashPassword } from '../lib/password.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const rec = error as { code?: unknown; cause?: unknown };
  if (rec.code === '23505') return true;
  if (typeof rec.cause === 'object' && rec.cause !== null) {
    return (rec.cause as { code?: unknown }).code === '23505';
  }
  return false;
}

export function registerUserRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/users',
    CORE_ROUTE_POLICIES['GET /api/users']!,
    async (c) => {
      const auth = c.get('auth');
      const rows = await deps.db
        .select()
        .from(users)
        .where(and(eq(users.storeId, auth.storeId), isNull(users.deletedAt)))
        .orderBy(asc(users.createdAt));

      return c.json({ users: rows.map(toSafeUser) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/users',
    CORE_ROUTE_POLICIES['POST /api/users']!,
    async (c) => {
      const auth = c.get('auth');
      const parsed = await parseJsonBody(c, createUserRequestSchema);
      if (!parsed.ok) return parsed.response;

      const { username, fullName, role, password } = parsed.data;
      const passwordHash = await hashPassword(password);
      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const created = await deps.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(users)
            .values({
              storeId: auth.storeId,
              username,
              fullName,
              role,
              passwordHash,
              isActive: true,
            })
            .returning();

          if (!inserted) {
            throw new Error('User insert returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'user.created',
            entityType: 'user',
            entityId: inserted.id,
            metadata: { username: inserted.username, role: inserted.role },
            ipAddress: clientIp,
          });

          return inserted;
        });

        return c.json({ user: toSafeUser(created) }, 201);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'USERNAME_TAKEN',
            'Username is already in use in this store',
          );
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'PATCH',
    '/api/users/:id',
    CORE_ROUTE_POLICIES['PATCH /api/users/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid user ID');
      }
      const targetUserId = idParsed.data;

      const bodyParsed = await parseJsonBody(c, updateUserRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const patch = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const newPasswordHash =
        patch.password !== undefined
          ? await hashPassword(patch.password)
          : undefined;

      const result = await deps.db.transaction(async (tx) => {
        const targetRows = await tx
          .select()
          .from(users)
          .where(
            and(
              eq(users.storeId, auth.storeId),
              eq(users.id, targetUserId),
              isNull(users.deletedAt),
            ),
          )
          .for('update')
          .limit(1);

        const target = targetRows[0];
        if (!target) {
          return {
            kind: 'error' as const,
            response: jsonError(c, 404, 'NOT_FOUND', 'User not found'),
          };
        }

        if (patch.isActive === false && target.id === auth.userId) {
          return {
            kind: 'error' as const,
            response: jsonError(
              c,
              400,
              'CANNOT_DEACTIVATE_SELF',
              'You cannot deactivate your own account',
            ),
          };
        }

        const deactivatingOwner =
          target.role === 'owner' &&
          target.isActive &&
          patch.isActive === false;
        const demotingOwner =
          target.role === 'owner' &&
          target.isActive &&
          patch.role !== undefined &&
          patch.role !== 'owner';

        if (deactivatingOwner || demotingOwner) {
          const activeOwners = await tx
            .select({ id: users.id })
            .from(users)
            .where(
              and(
                eq(users.storeId, auth.storeId),
                eq(users.role, 'owner'),
                eq(users.isActive, true),
                isNull(users.deletedAt),
              ),
            )
            .for('update');

          if (activeOwners.length <= 1) {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                400,
                'LAST_OWNER_REQUIRED',
                'Store must retain at least one active owner',
              ),
            };
          }
        }

        const now = new Date();
        const changedFields: string[] = [];
        if (
          patch.fullName !== undefined &&
          patch.fullName !== target.fullName
        ) {
          changedFields.push('fullName');
        }
        if (patch.role !== undefined && patch.role !== target.role) {
          changedFields.push('role');
        }
        if (
          patch.isActive !== undefined &&
          patch.isActive !== target.isActive
        ) {
          changedFields.push('isActive');
        }
        if (newPasswordHash !== undefined) {
          changedFields.push('password');
        }

        const [updated] = await tx
          .update(users)
          .set({
            fullName: patch.fullName ?? target.fullName,
            role: patch.role ?? target.role,
            isActive: patch.isActive ?? target.isActive,
            passwordHash: newPasswordHash ?? target.passwordHash,
            updatedAt: now,
          })
          .where(and(eq(users.storeId, auth.storeId), eq(users.id, target.id)))
          .returning();

        if (!updated) {
          throw new Error('User update returned no row');
        }

        if (patch.isActive === false || newPasswordHash !== undefined) {
          await tx
            .update(sessions)
            .set({ revokedAt: now })
            .where(
              and(
                eq(sessions.storeId, auth.storeId),
                eq(sessions.userId, target.id),
                isNull(sessions.revokedAt),
              ),
            );
        }

        if (patch.role !== undefined && patch.role !== target.role) {
          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'user.role_changed',
            entityType: 'user',
            entityId: target.id,
            metadata: {
              previousRole: target.role,
              newRole: patch.role,
            },
            ipAddress: clientIp,
          });
        }

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'user.updated',
          entityType: 'user',
          entityId: target.id,
          metadata: {
            fields: changedFields,
            isActive: updated.isActive,
          },
          ipAddress: clientIp,
        });

        return { kind: 'ok' as const, user: updated };
      });

      if (result.kind === 'error') {
        return result.response;
      }

      return c.json({ user: toSafeUser(result.user) }, 200);
    },
  );
}
