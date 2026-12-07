import {
  and,
  asc,
  eq,
  initializeStore,
  storeFeatures,
  storeSettings,
  type StoreFeatureRow,
  type StoreSettingsRow,
} from '@codro/db';
import {
  formatMilli,
  parseQuantityToMilli,
  storeFeatureKeyParamSchema,
  updateStoreFeatureRequestSchema,
  updateStoreSettingsRequestSchema,
  type StoreFeatureDto,
  type StoreSettingsDto,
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

function toStoreFeatureDto(row: StoreFeatureRow): StoreFeatureDto {
  return {
    featureKey: row.featureKey,
    enabled: row.enabled,
    enabledAt: row.enabledAt ? row.enabledAt.toISOString() : null,
    enabledBy: row.enabledBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStoreSettingsDto(row: StoreSettingsRow): StoreSettingsDto {
  return {
    id: row.id,
    storeId: row.storeId,
    allowNegativeStock: row.allowNegativeStock,
    defaultLowStockThreshold: formatMilli(
      parseQuantityToMilli(row.defaultLowStockThreshold),
    ),
    maxCashierDiscountBps: row.maxCashierDiscountBps,
    pricesIncludeVat: row.pricesIncludeVat,
    taxRegistrationNumber: row.taxRegistrationNumber,
    receiptHeaderAr: row.receiptHeaderAr,
    receiptFooterAr: row.receiptFooterAr,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function registerStoreRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/store/features',
    CORE_ROUTE_POLICIES['GET /api/store/features']!,
    async (c) => {
      const auth = c.get('auth');

      let rows = await deps.db
        .select()
        .from(storeFeatures)
        .where(eq(storeFeatures.storeId, auth.storeId))
        .orderBy(asc(storeFeatures.featureKey));

      if (rows.length === 0) {
        await initializeStore(deps.db, auth.storeId);
        rows = await deps.db
          .select()
          .from(storeFeatures)
          .where(eq(storeFeatures.storeId, auth.storeId))
          .orderBy(asc(storeFeatures.featureKey));
      }

      return c.json({ features: rows.map(toStoreFeatureDto) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'PATCH',
    '/api/store/features/:key',
    CORE_ROUTE_POLICIES['PATCH /api/store/features/:key']!,
    async (c) => {
      const auth = c.get('auth');
      const keyParsed = storeFeatureKeyParamSchema.safeParse(
        c.req.param('key'),
      );
      if (!keyParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid feature key');
      }
      const featureKey = keyParsed.data;

      const bodyParsed = await parseJsonBody(
        c,
        updateStoreFeatureRequestSchema,
      );
      if (!bodyParsed.ok) return bodyParsed.response;
      const { enabled } = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const updated = await deps.db.transaction(async (tx) => {
        let [existing] = await tx
          .select()
          .from(storeFeatures)
          .where(
            and(
              eq(storeFeatures.storeId, auth.storeId),
              eq(storeFeatures.featureKey, featureKey),
            ),
          )
          .for('update')
          .limit(1);

        if (!existing) {
          await initializeStore(tx, auth.storeId);
          [existing] = await tx
            .select()
            .from(storeFeatures)
            .where(
              and(
                eq(storeFeatures.storeId, auth.storeId),
                eq(storeFeatures.featureKey, featureKey),
              ),
            )
            .for('update')
            .limit(1);
        }

        if (!existing) {
          throw new Error(`Missing store_features row for "${featureKey}"`);
        }

        const now = new Date();
        const [saved] = await tx
          .update(storeFeatures)
          .set({
            enabled,
            enabledAt: enabled ? now : null,
            enabledBy: enabled ? auth.userId : null,
            updatedAt: now,
          })
          .where(
            and(
              eq(storeFeatures.storeId, auth.storeId),
              eq(storeFeatures.id, existing.id),
            ),
          )
          .returning();

        if (!saved) {
          throw new Error('Store feature update returned no row');
        }

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'store_feature.updated',
          entityType: 'store_feature',
          entityId: saved.id,
          metadata: {
            featureKey,
            previousEnabled: existing.enabled,
            enabled,
          },
          ipAddress: clientIp,
        });

        return saved;
      });

      return c.json({ feature: toStoreFeatureDto(updated) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/store/settings',
    CORE_ROUTE_POLICIES['GET /api/store/settings']!,
    async (c) => {
      const auth = c.get('auth');

      let [row] = await deps.db
        .select()
        .from(storeSettings)
        .where(eq(storeSettings.storeId, auth.storeId))
        .limit(1);

      if (!row) {
        await initializeStore(deps.db, auth.storeId);
        [row] = await deps.db
          .select()
          .from(storeSettings)
          .where(eq(storeSettings.storeId, auth.storeId))
          .limit(1);
      }

      if (!row) {
        throw new Error('Store settings missing after initialization');
      }

      return c.json({ settings: toStoreSettingsDto(row) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'PATCH',
    '/api/store/settings',
    CORE_ROUTE_POLICIES['PATCH /api/store/settings']!,
    async (c) => {
      const auth = c.get('auth');
      const bodyParsed = await parseJsonBody(
        c,
        updateStoreSettingsRequestSchema,
      );
      if (!bodyParsed.ok) return bodyParsed.response;
      const patch = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const updated = await deps.db.transaction(async (tx) => {
        let [existing] = await tx
          .select()
          .from(storeSettings)
          .where(eq(storeSettings.storeId, auth.storeId))
          .for('update')
          .limit(1);

        if (!existing) {
          await initializeStore(tx, auth.storeId);
          [existing] = await tx
            .select()
            .from(storeSettings)
            .where(eq(storeSettings.storeId, auth.storeId))
            .for('update')
            .limit(1);
        }

        if (!existing) {
          throw new Error('Store settings missing after initialization');
        }

        const nextThreshold =
          patch.defaultLowStockThreshold !== undefined
            ? formatMilli(parseQuantityToMilli(patch.defaultLowStockThreshold))
            : existing.defaultLowStockThreshold;

        const now = new Date();
        const [saved] = await tx
          .update(storeSettings)
          .set({
            allowNegativeStock:
              patch.allowNegativeStock !== undefined
                ? patch.allowNegativeStock
                : existing.allowNegativeStock,
            defaultLowStockThreshold: nextThreshold,
            maxCashierDiscountBps:
              patch.maxCashierDiscountBps !== undefined
                ? patch.maxCashierDiscountBps
                : existing.maxCashierDiscountBps,
            pricesIncludeVat:
              patch.pricesIncludeVat !== undefined
                ? patch.pricesIncludeVat
                : existing.pricesIncludeVat,
            taxRegistrationNumber:
              patch.taxRegistrationNumber !== undefined
                ? patch.taxRegistrationNumber
                : existing.taxRegistrationNumber,
            receiptHeaderAr:
              patch.receiptHeaderAr !== undefined
                ? patch.receiptHeaderAr
                : existing.receiptHeaderAr,
            receiptFooterAr:
              patch.receiptFooterAr !== undefined
                ? patch.receiptFooterAr
                : existing.receiptFooterAr,
            updatedAt: now,
          })
          .where(
            and(
              eq(storeSettings.storeId, auth.storeId),
              eq(storeSettings.id, existing.id),
            ),
          )
          .returning();

        if (!saved) {
          throw new Error('Store settings update returned no row');
        }

        const changedFields = (
          Object.keys(patch) as Array<keyof typeof patch>
        ).filter((key) => patch[key] !== undefined);

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'store_settings.updated',
          entityType: 'store_settings',
          entityId: saved.id,
          metadata: { changedFields },
          ipAddress: clientIp,
        });

        return saved;
      });

      return c.json({ settings: toStoreSettingsDto(updated) }, 200);
    },
  );
}
