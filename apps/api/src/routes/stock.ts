import {
  and,
  desc,
  eq,
  isNull,
  products,
  stockLevels,
  stockMovements,
  type StockMovementRow,
} from '@codro/db';
import {
  bigintToSafeInt,
  calculateWeightedAverageCostPiastres,
  formatMilli,
  parseQuantityToMilli,
  receiveStockRequestSchema,
  uuidParamSchema,
  type ReceiveStockResponse,
  type StockMovementDto,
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

const MAX_DB_QUANTITY_MILLI = 999_999_999_999n;

function parseSignedQuantityToMilli(value: string): bigint {
  if (value.startsWith('-')) {
    return -parseQuantityToMilli(value.slice(1));
  }
  return parseQuantityToMilli(value);
}

function toStockMovementDto(row: StockMovementRow): StockMovementDto {
  return {
    id: row.id,
    storeId: row.storeId,
    productId: row.productId,
    movementType: row.movementType,
    quantityDelta: formatMilli(parseSignedQuantityToMilli(row.quantityDelta)),
    quantityBefore: formatMilli(parseSignedQuantityToMilli(row.quantityBefore)),
    quantityAfter: formatMilli(parseSignedQuantityToMilli(row.quantityAfter)),
    unitCostPiastres:
      row.unitCostPiastres !== null
        ? bigintToSafeInt(row.unitCostPiastres)
        : null,
    referenceType: row.referenceType,
    referenceId: row.referenceId,
    reason: row.reason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export function registerStockRoutes(app: Hono<AppEnv>, deps: PolicyDeps): void {
  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/stock/receive',
    CORE_ROUTE_POLICIES['POST /api/stock/receive']!,
    async (c) => {
      const auth = c.get('auth');
      const bodyParsed = await parseJsonBody(c, receiveStockRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const body = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const result = await deps.db.transaction(async (tx) => {
        // Deadlock-free lock order: lock stock_levels FIRST, then products SECOND.
        let [stockRow] = await tx
          .select({ id: stockLevels.id, quantity: stockLevels.quantity })
          .from(stockLevels)
          .where(
            and(
              eq(stockLevels.storeId, auth.storeId),
              eq(stockLevels.productId, body.productId),
            ),
          )
          .for('update')
          .limit(1);

        if (!stockRow) {
          const [existingProduct] = await tx
            .select({ id: products.id })
            .from(products)
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.id, body.productId),
                isNull(products.deletedAt),
              ),
            )
            .limit(1);

          if (!existingProduct) {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                404,
                'PRODUCT_NOT_FOUND',
                'Product not found',
              ),
            };
          }

          await tx
            .insert(stockLevels)
            .values({
              storeId: auth.storeId,
              productId: body.productId,
              quantity: '0.000',
            })
            .onConflictDoNothing({
              target: [stockLevels.storeId, stockLevels.productId],
            });

          [stockRow] = await tx
            .select({ id: stockLevels.id, quantity: stockLevels.quantity })
            .from(stockLevels)
            .where(
              and(
                eq(stockLevels.storeId, auth.storeId),
                eq(stockLevels.productId, body.productId),
              ),
            )
            .for('update')
            .limit(1);
        }

        if (!stockRow) {
          throw new Error('Failed to lock stock_levels row');
        }

        const [product] = await tx
          .select({
            id: products.id,
            costPricePiastres: products.costPricePiastres,
          })
          .from(products)
          .where(
            and(
              eq(products.storeId, auth.storeId),
              eq(products.id, body.productId),
              isNull(products.deletedAt),
            ),
          )
          .for('update')
          .limit(1);

        if (!product) {
          return {
            kind: 'error' as const,
            response: jsonError(
              c,
              404,
              'PRODUCT_NOT_FOUND',
              'Product not found',
            ),
          };
        }

        const beforeMilli = parseSignedQuantityToMilli(stockRow.quantity);
        const deltaMilli = parseQuantityToMilli(body.quantity);
        const afterMilli = beforeMilli + deltaMilli;

        if (afterMilli > MAX_DB_QUANTITY_MILLI) {
          return {
            kind: 'error' as const,
            response: jsonError(
              c,
              400,
              'VALIDATION_ERROR',
              'Resulting stock quantity exceeds maximum allowed limit',
            ),
          };
        }

        const now = new Date();
        const beforeStr = formatMilli(beforeMilli);
        const deltaStr = formatMilli(deltaMilli);
        const afterStr = formatMilli(afterMilli);

        const previousCostPricePiastres = product.costPricePiastres;
        let newCostPricePiastres = product.costPricePiastres;
        let movementUnitCost = product.costPricePiastres;

        if (body.unitCostPiastres !== undefined) {
          const recvUnitCost = BigInt(body.unitCostPiastres);
          newCostPricePiastres = calculateWeightedAverageCostPiastres(
            beforeMilli,
            previousCostPricePiastres,
            deltaMilli,
            recvUnitCost,
          );
          movementUnitCost = recvUnitCost;

          await tx
            .update(products)
            .set({
              costPricePiastres: newCostPricePiastres,
              updatedAt: now,
            })
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.id, product.id),
              ),
            );
        }

        await tx
          .update(stockLevels)
          .set({
            quantity: afterStr,
            updatedAt: now,
          })
          .where(
            and(
              eq(stockLevels.storeId, auth.storeId),
              eq(stockLevels.id, stockRow.id),
            ),
          );

        const [movement] = await tx
          .insert(stockMovements)
          .values({
            storeId: auth.storeId,
            productId: product.id,
            movementType: 'purchase',
            quantityDelta: deltaStr,
            quantityBefore: beforeStr,
            quantityAfter: afterStr,
            unitCostPiastres: movementUnitCost,
            referenceType: 'stock_receive',
            referenceId: product.id,
            reason: body.reason ?? body.reference ?? null,
            createdBy: auth.userId,
          })
          .returning();

        if (!movement) {
          throw new Error('Stock movement insert returned no row');
        }

        const previousCostSafe = bigintToSafeInt(previousCostPricePiastres);
        const newCostSafe = bigintToSafeInt(newCostPricePiastres);

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'stock.received',
          entityType: 'product',
          entityId: product.id,
          metadata: {
            movementId: movement.id,
            quantityDelta: deltaStr,
            quantityBefore: beforeStr,
            quantityAfter: afterStr,
            unitCostPiastres: bigintToSafeInt(movementUnitCost),
            previousCostPricePiastres: previousCostSafe,
            newCostPricePiastres: newCostSafe,
            reference: body.reference ?? null,
            reason: body.reason ?? null,
          },
          ipAddress: clientIp,
        });

        return {
          kind: 'ok' as const,
          payload: {
            productId: product.id,
            quantity: afterStr,
            previousCostPricePiastres: previousCostSafe,
            newCostPricePiastres: newCostSafe,
            movement: toStockMovementDto(movement),
          } satisfies ReceiveStockResponse,
        };
      });

      if (result.kind === 'error') {
        return result.response;
      }

      return c.json(result.payload, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/stock/movements',
    CORE_ROUTE_POLICIES['GET /api/stock/movements']!,
    async (c) => {
      const auth = c.get('auth');
      const rawProductId = c.req.query('productId');
      const rawLimit = c.req.query('limit');

      const conditions = [eq(stockMovements.storeId, auth.storeId)];

      if (rawProductId !== undefined && rawProductId !== '') {
        const parsedId = uuidParamSchema.safeParse(rawProductId);
        if (!parsedId.success) {
          return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid productId');
        }
        conditions.push(eq(stockMovements.productId, parsedId.data));
      }

      let limit = 50;
      if (rawLimit !== undefined && rawLimit !== '') {
        if (!/^\d+$/.test(rawLimit)) {
          return jsonError(
            c,
            400,
            'VALIDATION_ERROR',
            'limit must be an integer between 1 and 200',
          );
        }
        const parsedLimit = Number(rawLimit);
        if (
          !Number.isSafeInteger(parsedLimit) ||
          parsedLimit < 1 ||
          parsedLimit > 200
        ) {
          return jsonError(
            c,
            400,
            'VALIDATION_ERROR',
            'limit must be an integer between 1 and 200',
          );
        }
        limit = parsedLimit;
      }

      const rows = await deps.db
        .select()
        .from(stockMovements)
        .where(and(...conditions))
        .orderBy(desc(stockMovements.createdAt))
        .limit(limit);

      return c.json({ movements: rows.map(toStockMovementDto) }, 200);
    },
  );
}
