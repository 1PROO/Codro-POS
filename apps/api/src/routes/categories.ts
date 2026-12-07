import { and, asc, categories, eq, isNull, type CategoryRow } from '@codro/db';
import {
  createCategoryRequestSchema,
  updateCategoryRequestSchema,
  uuidParamSchema,
  type CategoryDto,
} from '@codro/shared';
import type { Hono } from 'hono';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { jsonError, parseJsonBody } from '../lib/http.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

function toCategoryDto(row: CategoryRow): CategoryDto {
  return {
    id: row.id,
    storeId: row.storeId,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    slug: row.slug,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const rec = error as { code?: unknown; cause?: unknown };
  if (rec.code === '23505') return true;
  if (typeof rec.cause === 'object' && rec.cause !== null) {
    return (rec.cause as { code?: unknown }).code === '23505';
  }
  return false;
}

export function registerCategoryRoutes(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
): void {
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/categories',
    CORE_ROUTE_POLICIES['GET /api/categories']!,
    async (c) => {
      const auth = c.get('auth');
      const rows = await deps.db
        .select()
        .from(categories)
        .where(
          and(
            eq(categories.storeId, auth.storeId),
            isNull(categories.deletedAt),
          ),
        )
        .orderBy(asc(categories.sortOrder), asc(categories.nameAr));

      return c.json({ categories: rows.map(toCategoryDto) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/categories',
    CORE_ROUTE_POLICIES['POST /api/categories']!,
    async (c) => {
      const auth = c.get('auth');
      const parsed = await parseJsonBody(c, createCategoryRequestSchema);
      if (!parsed.ok) return parsed.response;
      const body = parsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const created = await deps.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(categories)
            .values({
              storeId: auth.storeId,
              nameAr: body.nameAr,
              nameEn: body.nameEn ?? null,
              slug: body.slug,
              sortOrder: body.sortOrder,
            })
            .returning();

          if (!inserted) {
            throw new Error('Category insert returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'category.created',
            entityType: 'category',
            entityId: inserted.id,
            metadata: {
              slug: inserted.slug,
              nameAr: inserted.nameAr,
            },
            ipAddress: clientIp,
          });

          return inserted;
        });

        return c.json({ category: toCategoryDto(created) }, 201);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'DUPLICATE_SLUG',
            'Category slug already exists in this store',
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
    '/api/categories/:id',
    CORE_ROUTE_POLICIES['PATCH /api/categories/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid category ID');
      }
      const categoryId = idParsed.data;

      const bodyParsed = await parseJsonBody(c, updateCategoryRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const patch = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const result = await deps.db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(categories)
            .where(
              and(
                eq(categories.storeId, auth.storeId),
                eq(categories.id, categoryId),
                isNull(categories.deletedAt),
              ),
            )
            .for('update')
            .limit(1);

          if (!existing) {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                404,
                'CATEGORY_NOT_FOUND',
                'Category not found',
              ),
            };
          }

          const now = new Date();
          const [updated] = await tx
            .update(categories)
            .set({
              nameAr:
                patch.nameAr !== undefined ? patch.nameAr : existing.nameAr,
              nameEn:
                patch.nameEn !== undefined ? patch.nameEn : existing.nameEn,
              slug: patch.slug !== undefined ? patch.slug : existing.slug,
              sortOrder:
                patch.sortOrder !== undefined
                  ? patch.sortOrder
                  : existing.sortOrder,
              updatedAt: now,
            })
            .where(
              and(
                eq(categories.storeId, auth.storeId),
                eq(categories.id, existing.id),
              ),
            )
            .returning();

          if (!updated) {
            throw new Error('Category update returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'category.updated',
            entityType: 'category',
            entityId: updated.id,
            metadata: {
              slug: updated.slug,
              changedFields: Object.keys(patch).filter(
                (k) => patch[k as keyof typeof patch] !== undefined,
              ),
            },
            ipAddress: clientIp,
          });

          return { kind: 'ok' as const, category: updated };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json({ category: toCategoryDto(result.category) }, 200);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'DUPLICATE_SLUG',
            'Category slug already exists in this store',
          );
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'DELETE',
    '/api/categories/:id',
    CORE_ROUTE_POLICIES['DELETE /api/categories/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid category ID');
      }
      const categoryId = idParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const deleted = await deps.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(categories)
          .where(
            and(
              eq(categories.storeId, auth.storeId),
              eq(categories.id, categoryId),
              isNull(categories.deletedAt),
            ),
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return null;
        }

        const now = new Date();
        await tx
          .update(categories)
          .set({
            deletedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(categories.storeId, auth.storeId),
              eq(categories.id, existing.id),
            ),
          );

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'category.deleted',
          entityType: 'category',
          entityId: existing.id,
          metadata: { slug: existing.slug },
          ipAddress: clientIp,
        });

        return existing;
      });

      if (!deleted) {
        return jsonError(c, 404, 'CATEGORY_NOT_FOUND', 'Category not found');
      }

      return c.json({ ok: true }, 200);
    },
  );
}
