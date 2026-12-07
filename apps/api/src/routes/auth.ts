import {
  and,
  eq,
  isNull,
  sessions,
  stores,
  users,
  type Database,
} from '@codro/db';
import { loginRequestSchema, type MeResponse } from '@codro/shared';
import type { Hono } from 'hono';
import type { AppConfigEnv } from '../config/env.ts';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { jsonError, parseJsonBody, toSafeUser } from '../lib/http.ts';
import type { LoginRateLimiter } from '../lib/login-rate-limiter.ts';
import { verifyDummyPassword, verifyPassword } from '../lib/password.ts';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  generateSessionToken,
  hashSessionToken,
} from '../lib/session-token.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

async function resolveSingleStoreId(db: Database): Promise<string | null> {
  const rows = await db.select({ id: stores.id }).from(stores).limit(2);
  if (rows.length === 1 && rows[0]) {
    return rows[0].id;
  }
  return null;
}

export function registerAuthRoutes(
  app: Hono<AppEnv>,
  deps: PolicyDeps & { rateLimiter: LoginRateLimiter; env: AppConfigEnv },
): void {
  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/auth/login',
    CORE_ROUTE_POLICIES['POST /api/auth/login']!,
    async (c) => {
      const parsed = await parseJsonBody(c, loginRequestSchema);
      if (!parsed.ok) return parsed.response;

      const { username, password } = parsed.data;
      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const rateCheck = deps.rateLimiter.check(clientIp, username);
      if (!rateCheck.allowed) {
        const matchedUsers = await deps.db
          .select({ id: users.id, storeId: users.storeId })
          .from(users)
          .where(and(eq(users.username, username), isNull(users.deletedAt)))
          .limit(2);

        const targetUser =
          matchedUsers.length === 1 ? matchedUsers[0] : undefined;
        const auditStoreId =
          targetUser?.storeId ?? (await resolveSingleStoreId(deps.db));

        if (auditStoreId) {
          await writeAuditLog(deps.db, {
            storeId: auditStoreId,
            actorId: targetUser?.id ?? null,
            action: 'auth.login_rate_limited',
            entityType: targetUser ? 'user' : 'auth',
            entityId: targetUser?.id ?? auditStoreId,
            metadata: {
              username,
              reason: rateCheck.reason,
              retryAfterSeconds: rateCheck.retryAfterSeconds,
            },
            ipAddress: clientIp,
          });
        }

        c.header('Retry-After', String(rateCheck.retryAfterSeconds));
        return jsonError(
          c,
          429,
          'RATE_LIMITED',
          'Too many failed login attempts. Please try again later.',
          { retryAfterSeconds: rateCheck.retryAfterSeconds },
        );
      }

      const candidateRows = await deps.db
        .select({
          user: users,
          storeNameAr: stores.nameAr,
          storeNameEn: stores.nameEn,
        })
        .from(users)
        .innerJoin(stores, eq(users.storeId, stores.id))
        .where(and(eq(users.username, username), isNull(users.deletedAt)))
        .limit(2);

      if (candidateRows.length !== 1 || !candidateRows[0]) {
        await verifyDummyPassword(password);
        deps.rateLimiter.recordFailure(clientIp, username);

        const singleStoreId = await resolveSingleStoreId(deps.db);
        if (singleStoreId) {
          await writeAuditLog(deps.db, {
            storeId: singleStoreId,
            actorId: null,
            action: 'auth.login_failed',
            entityType: 'auth',
            entityId: singleStoreId,
            metadata: {
              username,
              reason:
                candidateRows.length > 1
                  ? 'ambiguous_username'
                  : 'unknown_user',
            },
            ipAddress: clientIp,
          });
        }

        return jsonError(
          c,
          401,
          'INVALID_CREDENTIALS',
          'Invalid username or password',
        );
      }

      const match = candidateRows[0];
      if (!match.user.isActive) {
        await verifyDummyPassword(password);
        deps.rateLimiter.recordFailure(clientIp, username);
        await writeAuditLog(deps.db, {
          storeId: match.user.storeId,
          actorId: match.user.id,
          action: 'auth.login_failed',
          entityType: 'user',
          entityId: match.user.id,
          metadata: { username, reason: 'inactive_user' },
          ipAddress: clientIp,
        });

        return jsonError(
          c,
          401,
          'INVALID_CREDENTIALS',
          'Invalid username or password',
        );
      }

      const passwordValid = await verifyPassword(
        match.user.passwordHash,
        password,
      );
      if (!passwordValid) {
        deps.rateLimiter.recordFailure(clientIp, username);
        await writeAuditLog(deps.db, {
          storeId: match.user.storeId,
          actorId: match.user.id,
          action: 'auth.login_failed',
          entityType: 'user',
          entityId: match.user.id,
          metadata: { username, reason: 'wrong_password' },
          ipAddress: clientIp,
        });

        return jsonError(
          c,
          401,
          'INVALID_CREDENTIALS',
          'Invalid username or password',
        );
      }

      deps.rateLimiter.recordSuccess(username);

      const rawToken = generateSessionToken();
      const tokenHash = hashSessionToken(rawToken);
      const expiresAt = new Date(
        Date.now() + deps.env.SESSION_TTL_HOURS * 3600 * 1000,
      );
      const userAgent = c.req.header('user-agent')?.slice(0, 512) ?? null;

      await deps.db.transaction(async (tx) => {
        await tx.insert(sessions).values({
          storeId: match.user.storeId,
          userId: match.user.id,
          tokenHash,
          expiresAt,
          ipAddress: clientIp,
          userAgent,
        });

        await writeAuditLog(tx, {
          storeId: match.user.storeId,
          actorId: match.user.id,
          action: 'auth.login_success',
          entityType: 'user',
          entityId: match.user.id,
          metadata: { role: match.user.role },
          ipAddress: clientIp,
        });
      });

      c.header('Set-Cookie', buildSessionCookie(rawToken, deps.env));

      const responseBody: MeResponse = {
        user: toSafeUser(match.user),
        store: {
          id: match.user.storeId,
          nameAr: match.storeNameAr,
          nameEn: match.storeNameEn,
        },
      };

      return c.json(responseBody, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/auth/logout',
    CORE_ROUTE_POLICIES['POST /api/auth/logout']!,
    async (c) => {
      const auth = c.get('auth');
      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      await deps.db.transaction(async (tx) => {
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(sessions.id, auth.sessionId),
              eq(sessions.storeId, auth.storeId),
              isNull(sessions.revokedAt),
            ),
          );

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'auth.logout',
          entityType: 'session',
          entityId: auth.sessionId,
          metadata: {},
          ipAddress: clientIp,
        });
      });

      c.header('Set-Cookie', buildClearSessionCookie(deps.env));
      return c.json({ ok: true }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/me',
    CORE_ROUTE_POLICIES['GET /api/me']!,
    (c) => {
      const auth = c.get('auth');
      const body: MeResponse = {
        user: auth.user,
        store: auth.store,
      };
      return c.json(body, 200);
    },
  );
}
