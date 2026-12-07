import {
  and,
  asc,
  eq,
  scaleBarcodeConfigs,
  type ScaleBarcodeConfigRow,
} from '@codro/db';
import {
  createScaleConfigRequestSchema,
  inferScaleBarcodeConfigFromSample,
  inferScaleConfigRequestSchema,
  SCALE_BARCODE_PRESETS,
  toParsedScaleBarcodeDto,
  updateScaleConfigRequestSchema,
  uuidParamSchema,
  type InferScaleConfigResponse,
  type ScaleConfigDto,
} from '@codro/shared';
import type { Hono } from 'hono';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { jsonError, parseJsonBody } from '../lib/http.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  requireFeature,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

function toScaleConfigDto(row: ScaleBarcodeConfigRow): ScaleConfigDto {
  return {
    id: row.id,
    storeId: row.storeId,
    name: row.name,
    prefix: row.prefix,
    barcodeLength: row.barcodeLength,
    productCodeLength: row.productCodeLength,
    valueType: row.valueType,
    valueLength: row.valueLength,
    valueDecimals: row.valueDecimals,
    hasCheckDigit: row.hasCheckDigit,
    isActive: row.isActive,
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

export function registerScaleConfigRoutes(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
): void {
  const weightedFeatureGuard = requireFeature(deps.db, 'weighted_items');

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/scale-configs/presets',
    CORE_ROUTE_POLICIES['GET /api/scale-configs/presets']!,
    (c) => c.json({ presets: SCALE_BARCODE_PRESETS }, 200),
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/scale-configs',
    CORE_ROUTE_POLICIES['GET /api/scale-configs']!,
    weightedFeatureGuard,
    async (c) => {
      const auth = c.get('auth');
      const includeInactive = c.req.query('includeInactive') === 'true';

      const conditions = [eq(scaleBarcodeConfigs.storeId, auth.storeId)];
      if (!includeInactive) {
        conditions.push(eq(scaleBarcodeConfigs.isActive, true));
      }

      const rows = await deps.db
        .select()
        .from(scaleBarcodeConfigs)
        .where(and(...conditions))
        .orderBy(
          asc(scaleBarcodeConfigs.prefix),
          asc(scaleBarcodeConfigs.createdAt),
        );

      return c.json({ scaleConfigs: rows.map(toScaleConfigDto) }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/scale-configs/infer',
    CORE_ROUTE_POLICIES['POST /api/scale-configs/infer']!,
    weightedFeatureGuard,
    async (c) => {
      const bodyParsed = await parseJsonBody(c, inferScaleConfigRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;

      const {
        sampleBarcode,
        knownProductCode,
        valueType,
        knownValueStr,
        name,
      } = bodyParsed.data;
      const inferred = inferScaleBarcodeConfigFromSample({
        sampleBarcode,
        knownProductCode,
        valueType,
        knownValueStr,
        ...(name !== undefined ? { name } : {}),
      });
      if (!inferred.ok) {
        return jsonError(c, 400, 'VALIDATION_ERROR', inferred.error);
      }

      const responseBody: InferScaleConfigResponse = {
        config: inferred.config,
        preview: toParsedScaleBarcodeDto(inferred.preview),
      };
      return c.json(responseBody, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/scale-configs',
    CORE_ROUTE_POLICIES['POST /api/scale-configs']!,
    weightedFeatureGuard,
    async (c) => {
      const auth = c.get('auth');
      const bodyParsed = await parseJsonBody(c, createScaleConfigRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const body = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const created = await deps.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(scaleBarcodeConfigs)
            .values({
              storeId: auth.storeId,
              name: body.name,
              prefix: body.prefix,
              barcodeLength: body.barcodeLength,
              productCodeLength: body.productCodeLength,
              valueType: body.valueType,
              valueLength: body.valueLength,
              valueDecimals: body.valueDecimals,
              hasCheckDigit: body.hasCheckDigit,
              isActive: body.isActive,
            })
            .returning();

          if (!inserted) {
            throw new Error('Scale config insert returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'scale_config.created',
            entityType: 'scale_barcode_config',
            entityId: inserted.id,
            metadata: {
              prefix: inserted.prefix,
              valueType: inserted.valueType,
              barcodeLength: inserted.barcodeLength,
            },
            ipAddress: clientIp,
          });

          return inserted;
        });

        return c.json({ scaleConfig: toScaleConfigDto(created) }, 201);
      } catch (err) {
        if (isUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'DUPLICATE_PREFIX',
            'An active scale barcode config with this prefix already exists in this store',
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
    '/api/scale-configs/:id',
    CORE_ROUTE_POLICIES['PATCH /api/scale-configs/:id']!,
    weightedFeatureGuard,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid scale config ID');
      }
      const configId = idParsed.data;

      const bodyParsed = await parseJsonBody(c, updateScaleConfigRequestSchema);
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
            .from(scaleBarcodeConfigs)
            .where(
              and(
                eq(scaleBarcodeConfigs.storeId, auth.storeId),
                eq(scaleBarcodeConfigs.id, configId),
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
                'NOT_FOUND',
                'Scale barcode config not found',
              ),
            };
          }

          const nextPrefix =
            patch.prefix !== undefined ? patch.prefix : existing.prefix;
          const nextBarcodeLength =
            patch.barcodeLength !== undefined
              ? patch.barcodeLength
              : existing.barcodeLength;
          const nextProductCodeLength =
            patch.productCodeLength !== undefined
              ? patch.productCodeLength
              : existing.productCodeLength;
          const nextValueLength =
            patch.valueLength !== undefined
              ? patch.valueLength
              : existing.valueLength;
          const nextHasCheckDigit =
            patch.hasCheckDigit !== undefined
              ? patch.hasCheckDigit
              : existing.hasCheckDigit;

          const expectedLength =
            nextPrefix.length +
            nextProductCodeLength +
            nextValueLength +
            (nextHasCheckDigit ? 1 : 0);

          if (expectedLength !== nextBarcodeLength) {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                400,
                'VALIDATION_ERROR',
                'prefix.length + productCodeLength + valueLength + checkDigit must equal barcodeLength',
              ),
            };
          }

          const now = new Date();
          const [updated] = await tx
            .update(scaleBarcodeConfigs)
            .set({
              name: patch.name !== undefined ? patch.name : existing.name,
              prefix: nextPrefix,
              barcodeLength: nextBarcodeLength,
              productCodeLength: nextProductCodeLength,
              valueType:
                patch.valueType !== undefined
                  ? patch.valueType
                  : existing.valueType,
              valueLength: nextValueLength,
              valueDecimals:
                patch.valueDecimals !== undefined
                  ? patch.valueDecimals
                  : existing.valueDecimals,
              hasCheckDigit: nextHasCheckDigit,
              isActive:
                patch.isActive !== undefined
                  ? patch.isActive
                  : existing.isActive,
              updatedAt: now,
            })
            .where(
              and(
                eq(scaleBarcodeConfigs.storeId, auth.storeId),
                eq(scaleBarcodeConfigs.id, existing.id),
              ),
            )
            .returning();

          if (!updated) {
            throw new Error('Scale config update returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'scale_config.updated',
            entityType: 'scale_barcode_config',
            entityId: updated.id,
            metadata: {
              prefix: updated.prefix,
              isActive: updated.isActive,
              changedFields: Object.keys(patch).filter(
                (k) => patch[k as keyof typeof patch] !== undefined,
              ),
            },
            ipAddress: clientIp,
          });

          return { kind: 'ok' as const, scaleConfig: updated };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json(
          { scaleConfig: toScaleConfigDto(result.scaleConfig) },
          200,
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          return jsonError(
            c,
            409,
            'DUPLICATE_PREFIX',
            'An active scale barcode config with this prefix already exists in this store',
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
    '/api/scale-configs/:id',
    CORE_ROUTE_POLICIES['DELETE /api/scale-configs/:id']!,
    weightedFeatureGuard,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid scale config ID');
      }
      const configId = idParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const deactivated = await deps.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(scaleBarcodeConfigs)
          .where(
            and(
              eq(scaleBarcodeConfigs.storeId, auth.storeId),
              eq(scaleBarcodeConfigs.id, configId),
              eq(scaleBarcodeConfigs.isActive, true),
            ),
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return null;
        }

        await tx
          .update(scaleBarcodeConfigs)
          .set({
            isActive: false,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(scaleBarcodeConfigs.storeId, auth.storeId),
              eq(scaleBarcodeConfigs.id, existing.id),
            ),
          );

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'scale_config.deleted',
          entityType: 'scale_barcode_config',
          entityId: existing.id,
          metadata: { prefix: existing.prefix },
          ipAddress: clientIp,
        });

        return existing;
      });

      if (!deactivated) {
        return jsonError(c, 404, 'NOT_FOUND', 'Scale barcode config not found');
      }

      return c.json({ ok: true }, 200);
    },
  );
}
