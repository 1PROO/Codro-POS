import {
  and,
  asc,
  categories,
  desc,
  eq,
  getCurrentPrice,
  isNull,
  productBarcodes,
  products,
  scaleBarcodeConfigs,
  sql,
  stockLevels,
  stockMovements,
  storeFeatures,
  type CurrentPriceResult,
  type ProductBarcodeRow,
  type ProductRow,
  type ScaleBarcodeConfigRow,
} from '@codro/db';
import {
  addProductBarcodeRequestSchema,
  barcodeSchema,
  bigintToSafeInt,
  createProductRequestSchema,
  formatMilli,
  importCsvRequestSchema,
  parseQuantityToMilli,
  parseScaleBarcode,
  toParsedScaleBarcodeDto,
  updateProductRequestSchema,
  uuidParamSchema,
  type BarcodeLookupResponse,
  type ProductBarcodeDto,
  type ProductCashierDto,
  type ProductManagerDto,
  type ScaleConfigDto,
  type UserRole,
} from '@codro/shared';
import type { Hono } from 'hono';
import { writeAuditLog } from '../lib/audit.ts';
import { resolveClientIp } from '../lib/client-ip.ts';
import { importProductsFromCsv, InvalidCsvError } from '../lib/csv-import.ts';
import { jsonError, parseJsonBody } from '../lib/http.ts';
import {
  CORE_ROUTE_POLICIES,
  registerPolicyRoute,
  type PolicyDeps,
} from '../middleware/rbac.ts';
import type { AppEnv } from '../types.ts';

function parseSignedQuantityToMilli(value: string): bigint {
  if (value.startsWith('-')) {
    return -parseQuantityToMilli(value.slice(1));
  }
  return parseQuantityToMilli(value);
}

function toProductBarcodeDto(row: ProductBarcodeRow): ProductBarcodeDto {
  return {
    id: row.id,
    productId: row.productId,
    barcode: row.barcode,
    packQuantity: formatMilli(parseQuantityToMilli(row.packQuantity)),
    isPrimary: row.isPrimary,
    createdAt: row.createdAt.toISOString(),
  };
}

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

export function toProductResponse(
  row: ProductRow,
  barcodes: readonly ProductBarcodeRow[],
  stockQty: string | undefined,
  role: UserRole,
  currentPrice?: CurrentPriceResult,
): ProductCashierDto | ProductManagerDto {
  const sellingPricePiastres = bigintToSafeInt(
    currentPrice ? currentPrice.sellingPricePiastres : row.sellingPricePiastres,
  );
  const vatRateBps = currentPrice ? currentPrice.vatRateBps : row.vatRateBps;
  const unitType = currentPrice ? currentPrice.unitType : row.unitType;

  const base: ProductCashierDto = {
    id: row.id,
    storeId: row.storeId,
    categoryId: row.categoryId,
    sku: row.sku,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    description: row.description,
    images: row.images,
    slug: row.slug,
    isPublished: row.isPublished,
    soldBy: row.soldBy,
    unitType,
    sellingPricePiastres,
    trackInventory: row.trackInventory,
    lowStockThreshold:
      row.lowStockThreshold !== null
        ? formatMilli(parseQuantityToMilli(row.lowStockThreshold))
        : null,
    vatRateBps,
    itemCode: row.itemCode,
    stockQuantity: formatMilli(parseSignedQuantityToMilli(stockQty ?? '0.000')),
    barcodes: barcodes.map(toProductBarcodeDto),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };

  if (role === 'cashier') {
    return base;
  }

  return {
    ...base,
    costPricePiastres: bigintToSafeInt(row.costPricePiastres),
  };
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function extractPgError(error: unknown): {
  code: string | undefined;
  constraint: string | undefined;
} {
  if (typeof error !== 'object' || error === null) {
    return { code: undefined, constraint: undefined };
  }
  const rec = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: unknown;
  };
  if (typeof rec.code === 'string') {
    return {
      code: rec.code,
      constraint:
        typeof rec.constraint === 'string' ? rec.constraint : undefined,
    };
  }
  if (typeof rec.cause === 'object' && rec.cause !== null) {
    const cause = rec.cause as { code?: unknown; constraint?: unknown };
    return {
      code: typeof cause.code === 'string' ? cause.code : undefined,
      constraint:
        typeof cause.constraint === 'string' ? cause.constraint : undefined,
    };
  }
  return { code: undefined, constraint: undefined };
}

function mapProductUniqueError(constraint: string | undefined): {
  code: 'DUPLICATE_SKU' | 'DUPLICATE_SLUG' | 'DUPLICATE_BARCODE' | 'CONFLICT';
  message: string;
} {
  if (constraint === 'products_store_sku_active_idx') {
    return {
      code: 'DUPLICATE_SKU',
      message: 'SKU already exists in this store',
    };
  }
  if (constraint === 'products_store_slug_active_idx') {
    return {
      code: 'DUPLICATE_SLUG',
      message: 'Product slug already exists in this store',
    };
  }
  if (constraint === 'product_barcodes_store_barcode_active_idx') {
    return {
      code: 'DUPLICATE_BARCODE',
      message: 'Barcode already exists in this store',
    };
  }
  return {
    code: 'CONFLICT',
    message: 'Unique constraint conflict',
  };
}

export function registerProductRoutes(
  app: Hono<AppEnv>,
  deps: PolicyDeps,
): void {
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/products',
    CORE_ROUTE_POLICIES['GET /api/products']!,
    async (c) => {
      const auth = c.get('auth');
      const rawQ = c.req.query('q')?.trim() ?? '';
      const rawCategoryId = c.req.query('categoryId');
      const rawPublishedOnly = c.req.query('publishedOnly');

      const conditions = [
        eq(products.storeId, auth.storeId),
        isNull(products.deletedAt),
      ];

      if (rawCategoryId !== undefined && rawCategoryId !== '') {
        const catParsed = uuidParamSchema.safeParse(rawCategoryId);
        if (!catParsed.success) {
          return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid categoryId');
        }
        conditions.push(eq(products.categoryId, catParsed.data));
      }

      if (rawPublishedOnly !== undefined && rawPublishedOnly !== '') {
        if (rawPublishedOnly !== 'true' && rawPublishedOnly !== 'false') {
          return jsonError(
            c,
            400,
            'VALIDATION_ERROR',
            'publishedOnly must be "true" or "false"',
          );
        }
        if (rawPublishedOnly === 'true') {
          conditions.push(eq(products.isPublished, true));
        }
      }

      if (rawQ.length > 0) {
        const pattern = `%${escapeLikePattern(rawQ)}%`;
        conditions.push(
          sql`(
            ${products.nameAr} ILIKE ${pattern} ESCAPE '\\'
            OR COALESCE(${products.nameEn}, '') ILIKE ${pattern} ESCAPE '\\'
            OR ${products.sku} ILIKE ${pattern} ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM product_barcodes pb
              WHERE pb.store_id = ${products.storeId}
                AND pb.product_id = ${products.id}
                AND pb.deleted_at IS NULL
                AND pb.barcode ILIKE ${pattern} ESCAPE '\\'
            )
          )`,
        );
      }

      const productRows = await deps.db
        .select()
        .from(products)
        .where(and(...conditions))
        .orderBy(asc(products.nameAr), asc(products.sku));

      if (productRows.length === 0) {
        return c.json({ products: [] }, 200);
      }

      const [stockRows, barcodeRows] = await Promise.all([
        deps.db
          .select({
            productId: stockLevels.productId,
            quantity: stockLevels.quantity,
          })
          .from(stockLevels)
          .where(eq(stockLevels.storeId, auth.storeId)),
        deps.db
          .select()
          .from(productBarcodes)
          .where(
            and(
              eq(productBarcodes.storeId, auth.storeId),
              isNull(productBarcodes.deletedAt),
            ),
          )
          .orderBy(
            desc(productBarcodes.isPrimary),
            asc(productBarcodes.createdAt),
          ),
      ]);

      const stockMap = new Map(
        stockRows.map((s) => [s.productId, s.quantity] as const),
      );
      const barcodeMap = new Map<string, ProductBarcodeRow[]>();
      for (const b of barcodeRows) {
        const list = barcodeMap.get(b.productId);
        if (list) {
          list.push(b);
        } else {
          barcodeMap.set(b.productId, [b]);
        }
      }

      const dtos = productRows.map((row) =>
        toProductResponse(
          row,
          barcodeMap.get(row.id) ?? [],
          stockMap.get(row.id),
          auth.role,
        ),
      );

      return c.json({ products: dtos }, 200);
    },
  );

  // Register static sub-paths BEFORE `/api/products/:id`
  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/products/lookup/:barcode',
    CORE_ROUTE_POLICIES['GET /api/products/lookup/:barcode']!,
    async (c) => {
      const auth = c.get('auth');
      const barcodeParsed = barcodeSchema.safeParse(c.req.param('barcode'));
      if (!barcodeParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid barcode');
      }
      const barcode = barcodeParsed.data;

      const [directMatch] = await deps.db
        .select({
          product: products,
          matchedBarcode: productBarcodes,
        })
        .from(productBarcodes)
        .innerJoin(
          products,
          and(
            eq(productBarcodes.storeId, products.storeId),
            eq(productBarcodes.productId, products.id),
          ),
        )
        .where(
          and(
            eq(productBarcodes.storeId, auth.storeId),
            eq(productBarcodes.barcode, barcode),
            isNull(productBarcodes.deletedAt),
            isNull(products.deletedAt),
          ),
        )
        .limit(1);

      if (directMatch) {
        const [currentPrice, stockRows, barcodes] = await Promise.all([
          getCurrentPrice(directMatch.product.id, auth.storeId, deps.db),
          deps.db
            .select({ quantity: stockLevels.quantity })
            .from(stockLevels)
            .where(
              and(
                eq(stockLevels.storeId, auth.storeId),
                eq(stockLevels.productId, directMatch.product.id),
              ),
            )
            .limit(1),
          deps.db
            .select()
            .from(productBarcodes)
            .where(
              and(
                eq(productBarcodes.storeId, auth.storeId),
                eq(productBarcodes.productId, directMatch.product.id),
                isNull(productBarcodes.deletedAt),
              ),
            )
            .orderBy(
              desc(productBarcodes.isPrimary),
              asc(productBarcodes.createdAt),
            ),
        ]);

        const matchedBarcodeDto = toProductBarcodeDto(
          directMatch.matchedBarcode,
        );
        const productDto = toProductResponse(
          directMatch.product,
          barcodes,
          stockRows[0]?.quantity,
          auth.role,
          currentPrice,
        );

        const responseBody: BarcodeLookupResponse = {
          kind: 'product',
          product: productDto,
          matchedBarcode: matchedBarcodeDto,
          packQuantity: matchedBarcodeDto.packQuantity,
        };
        return c.json(responseBody, 200);
      }

      const [weightedFeature] = await deps.db
        .select({ enabled: storeFeatures.enabled })
        .from(storeFeatures)
        .where(
          and(
            eq(storeFeatures.storeId, auth.storeId),
            eq(storeFeatures.featureKey, 'weighted_items'),
          ),
        )
        .limit(1);

      if (weightedFeature?.enabled) {
        const activeConfigs = await deps.db
          .select()
          .from(scaleBarcodeConfigs)
          .where(
            and(
              eq(scaleBarcodeConfigs.storeId, auth.storeId),
              eq(scaleBarcodeConfigs.isActive, true),
            ),
          );

        const parsed = parseScaleBarcode(barcode, activeConfigs);
        if (parsed) {
          const [scaleProduct] = await deps.db
            .select()
            .from(products)
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.sku, parsed.productCode),
                eq(products.soldBy, 'weight'),
                isNull(products.deletedAt),
              ),
            )
            .limit(1);

          const matchedConfig = activeConfigs.find(
            (cfg) => cfg.id === parsed.configId,
          );

          if (scaleProduct && matchedConfig) {
            const [currentPrice, stockRows, barcodes] = await Promise.all([
              getCurrentPrice(scaleProduct.id, auth.storeId, deps.db),
              deps.db
                .select({ quantity: stockLevels.quantity })
                .from(stockLevels)
                .where(
                  and(
                    eq(stockLevels.storeId, auth.storeId),
                    eq(stockLevels.productId, scaleProduct.id),
                  ),
                )
                .limit(1),
              deps.db
                .select()
                .from(productBarcodes)
                .where(
                  and(
                    eq(productBarcodes.storeId, auth.storeId),
                    eq(productBarcodes.productId, scaleProduct.id),
                    isNull(productBarcodes.deletedAt),
                  ),
                )
                .orderBy(
                  desc(productBarcodes.isPrimary),
                  asc(productBarcodes.createdAt),
                ),
            ]);

            const productDto = toProductResponse(
              scaleProduct,
              barcodes,
              stockRows[0]?.quantity,
              auth.role,
              currentPrice,
            );

            const responseBody: BarcodeLookupResponse = {
              kind: 'scale',
              product: productDto,
              scaleConfig: toScaleConfigDto(matchedConfig),
              parsed: toParsedScaleBarcodeDto(parsed),
            };
            return c.json(responseBody, 200);
          }
        }
      }

      return jsonError(
        c,
        404,
        'PRODUCT_NOT_FOUND',
        'No active product matches the scanned barcode',
      );
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/products/import-csv',
    CORE_ROUTE_POLICIES['POST /api/products/import-csv']!,
    async (c) => {
      const auth = c.get('auth');
      const parsed = await parseJsonBody(c, importCsvRequestSchema);
      if (!parsed.ok) return parsed.response;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const result = await importProductsFromCsv({
          db: deps.db,
          storeId: auth.storeId,
          actorId: auth.userId,
          csvText: parsed.data.csvText,
          ipAddress: clientIp,
        });
        return c.json(result, 200);
      } catch (err) {
        if (err instanceof InvalidCsvError) {
          return jsonError(c, 400, 'INVALID_CSV', err.message);
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'GET',
    '/api/products/:id',
    CORE_ROUTE_POLICIES['GET /api/products/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid product ID');
      }
      const productId = idParsed.data;

      const [product] = await deps.db
        .select()
        .from(products)
        .where(
          and(
            eq(products.storeId, auth.storeId),
            eq(products.id, productId),
            isNull(products.deletedAt),
          ),
        )
        .limit(1);

      if (!product) {
        return jsonError(c, 404, 'PRODUCT_NOT_FOUND', 'Product not found');
      }

      const [currentPrice, stockRows, barcodes] = await Promise.all([
        getCurrentPrice(product.id, auth.storeId, deps.db),
        deps.db
          .select({ quantity: stockLevels.quantity })
          .from(stockLevels)
          .where(
            and(
              eq(stockLevels.storeId, auth.storeId),
              eq(stockLevels.productId, product.id),
            ),
          )
          .limit(1),
        deps.db
          .select()
          .from(productBarcodes)
          .where(
            and(
              eq(productBarcodes.storeId, auth.storeId),
              eq(productBarcodes.productId, product.id),
              isNull(productBarcodes.deletedAt),
            ),
          )
          .orderBy(
            desc(productBarcodes.isPrimary),
            asc(productBarcodes.createdAt),
          ),
      ]);

      return c.json(
        {
          product: toProductResponse(
            product,
            barcodes,
            stockRows[0]?.quantity,
            auth.role,
            currentPrice,
          ),
        },
        200,
      );
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/products',
    CORE_ROUTE_POLICIES['POST /api/products']!,
    async (c) => {
      const auth = c.get('auth');
      const parsed = await parseJsonBody(c, createProductRequestSchema);
      if (!parsed.ok) return parsed.response;
      const body = parsed.data;

      if (body.soldBy === 'weight') {
        const [weightedFeature] = await deps.db
          .select({ enabled: storeFeatures.enabled })
          .from(storeFeatures)
          .where(
            and(
              eq(storeFeatures.storeId, auth.storeId),
              eq(storeFeatures.featureKey, 'weighted_items'),
            ),
          )
          .limit(1);

        if (!weightedFeature?.enabled) {
          return jsonError(
            c,
            403,
            'FEATURE_DISABLED',
            'Feature "weighted_items" is disabled for this store',
          );
        }
      }

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const result = await deps.db.transaction(async (tx) => {
          if (body.categoryId !== undefined && body.categoryId !== null) {
            const [cat] = await tx
              .select({ id: categories.id })
              .from(categories)
              .where(
                and(
                  eq(categories.storeId, auth.storeId),
                  eq(categories.id, body.categoryId),
                  isNull(categories.deletedAt),
                ),
              )
              .limit(1);

            if (!cat) {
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
          }

          const normalizedLowThreshold =
            body.lowStockThreshold !== undefined &&
            body.lowStockThreshold !== null
              ? formatMilli(parseQuantityToMilli(body.lowStockThreshold))
              : null;

          const [insertedProduct] = await tx
            .insert(products)
            .values({
              storeId: auth.storeId,
              categoryId: body.categoryId ?? null,
              sku: body.sku,
              nameAr: body.nameAr,
              nameEn: body.nameEn ?? null,
              description: body.description ?? null,
              images: body.images,
              slug: body.slug,
              isPublished: body.isPublished,
              soldBy: body.soldBy,
              unitType: body.unitType,
              costPricePiastres: BigInt(body.costPricePiastres),
              sellingPricePiastres: BigInt(body.sellingPricePiastres),
              trackInventory: body.trackInventory,
              lowStockThreshold: normalizedLowThreshold,
              vatRateBps: body.vatRateBps,
              itemCode: body.itemCode ?? null,
            })
            .returning();

          if (!insertedProduct) {
            throw new Error('Product insert returned no row');
          }

          const insertedBarcodes: ProductBarcodeRow[] = [];
          if (body.primaryBarcode !== undefined) {
            const [barcodeRow] = await tx
              .insert(productBarcodes)
              .values({
                storeId: auth.storeId,
                productId: insertedProduct.id,
                barcode: body.primaryBarcode,
                packQuantity: formatMilli(
                  parseQuantityToMilli(body.packQuantity),
                ),
                isPrimary: true,
              })
              .returning();

            if (barcodeRow) {
              insertedBarcodes.push(barcodeRow);
            }
          }

          const initialStockMilli = parseQuantityToMilli(body.initialStock);
          const initialStockStr = formatMilli(initialStockMilli);

          await tx.insert(stockLevels).values({
            storeId: auth.storeId,
            productId: insertedProduct.id,
            quantity: initialStockStr,
          });

          if (initialStockMilli > 0n) {
            await tx.insert(stockMovements).values({
              storeId: auth.storeId,
              productId: insertedProduct.id,
              movementType: 'adjustment',
              quantityDelta: initialStockStr,
              quantityBefore: '0.000',
              quantityAfter: initialStockStr,
              unitCostPiastres: insertedProduct.costPricePiastres,
              referenceType: 'initial_stock',
              referenceId: insertedProduct.id,
              reason: 'Initial stock on product creation',
              createdBy: auth.userId,
            });
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'product.created',
            entityType: 'product',
            entityId: insertedProduct.id,
            metadata: {
              sku: insertedProduct.sku,
              slug: insertedProduct.slug,
              soldBy: insertedProduct.soldBy,
              sellingPricePiastres: body.sellingPricePiastres,
              costPricePiastres: body.costPricePiastres,
            },
            ipAddress: clientIp,
          });

          return {
            kind: 'ok' as const,
            product: insertedProduct,
            barcodes: insertedBarcodes,
            stockQty: initialStockStr,
          };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json(
          {
            product: toProductResponse(
              result.product,
              result.barcodes,
              result.stockQty,
              auth.role,
            ),
          },
          201,
        );
      } catch (err) {
        const pgErr = extractPgError(err);
        if (pgErr.code === '23505') {
          const mapped = mapProductUniqueError(pgErr.constraint);
          return jsonError(c, 409, mapped.code, mapped.message);
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'PATCH',
    '/api/products/:id',
    CORE_ROUTE_POLICIES['PATCH /api/products/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid product ID');
      }
      const productId = idParsed.data;

      const bodyParsed = await parseJsonBody(c, updateProductRequestSchema);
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
            .from(products)
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.id, productId),
                isNull(products.deletedAt),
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
                'PRODUCT_NOT_FOUND',
                'Product not found',
              ),
            };
          }

          const nextSoldBy =
            patch.soldBy !== undefined ? patch.soldBy : existing.soldBy;
          const nextUnitType =
            patch.unitType !== undefined ? patch.unitType : existing.unitType;

          if (nextSoldBy === 'unit' && nextUnitType !== 'piece') {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                400,
                'VALIDATION_ERROR',
                'Products sold by unit must use unitType "piece"',
              ),
            };
          }
          if (nextSoldBy === 'weight' && nextUnitType === 'piece') {
            return {
              kind: 'error' as const,
              response: jsonError(
                c,
                400,
                'VALIDATION_ERROR',
                'Products sold by weight must use unitType "kg" or "g"',
              ),
            };
          }

          if (nextSoldBy === 'weight' && patch.soldBy === 'weight') {
            const [weightedFeature] = await tx
              .select({ enabled: storeFeatures.enabled })
              .from(storeFeatures)
              .where(
                and(
                  eq(storeFeatures.storeId, auth.storeId),
                  eq(storeFeatures.featureKey, 'weighted_items'),
                ),
              )
              .limit(1);

            if (!weightedFeature?.enabled) {
              return {
                kind: 'error' as const,
                response: jsonError(
                  c,
                  403,
                  'FEATURE_DISABLED',
                  'Feature "weighted_items" is disabled for this store',
                ),
              };
            }
          }

          if (patch.categoryId !== undefined && patch.categoryId !== null) {
            const [cat] = await tx
              .select({ id: categories.id })
              .from(categories)
              .where(
                and(
                  eq(categories.storeId, auth.storeId),
                  eq(categories.id, patch.categoryId),
                  isNull(categories.deletedAt),
                ),
              )
              .limit(1);

            if (!cat) {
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
          }

          const nextLowStockThreshold =
            patch.lowStockThreshold !== undefined
              ? patch.lowStockThreshold !== null
                ? formatMilli(parseQuantityToMilli(patch.lowStockThreshold))
                : null
              : existing.lowStockThreshold;

          const nextCostPrice =
            patch.costPricePiastres !== undefined
              ? BigInt(patch.costPricePiastres)
              : existing.costPricePiastres;
          const nextSellingPrice =
            patch.sellingPricePiastres !== undefined
              ? BigInt(patch.sellingPricePiastres)
              : existing.sellingPricePiastres;

          const now = new Date();
          const [updated] = await tx
            .update(products)
            .set({
              categoryId:
                patch.categoryId !== undefined
                  ? patch.categoryId
                  : existing.categoryId,
              sku: patch.sku !== undefined ? patch.sku : existing.sku,
              nameAr:
                patch.nameAr !== undefined ? patch.nameAr : existing.nameAr,
              nameEn:
                patch.nameEn !== undefined ? patch.nameEn : existing.nameEn,
              description:
                patch.description !== undefined
                  ? patch.description
                  : existing.description,
              images:
                patch.images !== undefined ? patch.images : existing.images,
              slug: patch.slug !== undefined ? patch.slug : existing.slug,
              isPublished:
                patch.isPublished !== undefined
                  ? patch.isPublished
                  : existing.isPublished,
              soldBy: nextSoldBy,
              unitType: nextUnitType,
              costPricePiastres: nextCostPrice,
              sellingPricePiastres: nextSellingPrice,
              trackInventory:
                patch.trackInventory !== undefined
                  ? patch.trackInventory
                  : existing.trackInventory,
              lowStockThreshold: nextLowStockThreshold,
              vatRateBps:
                patch.vatRateBps !== undefined
                  ? patch.vatRateBps
                  : existing.vatRateBps,
              itemCode:
                patch.itemCode !== undefined
                  ? patch.itemCode
                  : existing.itemCode,
              updatedAt: now,
            })
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.id, existing.id),
              ),
            )
            .returning();

          if (!updated) {
            throw new Error('Product update returned no row');
          }

          const changedFields = (
            Object.keys(patch) as Array<keyof typeof patch>
          ).filter((k) => patch[k] !== undefined);

          const metadata: Record<string, unknown> = { changedFields };
          if (nextSellingPrice !== existing.sellingPricePiastres) {
            metadata['previousSellingPricePiastres'] = bigintToSafeInt(
              existing.sellingPricePiastres,
            );
            metadata['newSellingPricePiastres'] =
              bigintToSafeInt(nextSellingPrice);
          }
          if (nextCostPrice !== existing.costPricePiastres) {
            metadata['previousCostPricePiastres'] = bigintToSafeInt(
              existing.costPricePiastres,
            );
            metadata['newCostPricePiastres'] = bigintToSafeInt(nextCostPrice);
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'product.updated',
            entityType: 'product',
            entityId: updated.id,
            metadata,
            ipAddress: clientIp,
          });

          const [stockRows, barcodes] = await Promise.all([
            tx
              .select({ quantity: stockLevels.quantity })
              .from(stockLevels)
              .where(
                and(
                  eq(stockLevels.storeId, auth.storeId),
                  eq(stockLevels.productId, updated.id),
                ),
              )
              .limit(1),
            tx
              .select()
              .from(productBarcodes)
              .where(
                and(
                  eq(productBarcodes.storeId, auth.storeId),
                  eq(productBarcodes.productId, updated.id),
                  isNull(productBarcodes.deletedAt),
                ),
              )
              .orderBy(
                desc(productBarcodes.isPrimary),
                asc(productBarcodes.createdAt),
              ),
          ]);

          return {
            kind: 'ok' as const,
            product: updated,
            barcodes,
            stockQty: stockRows[0]?.quantity,
          };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json(
          {
            product: toProductResponse(
              result.product,
              result.barcodes,
              result.stockQty,
              auth.role,
            ),
          },
          200,
        );
      } catch (err) {
        const pgErr = extractPgError(err);
        if (pgErr.code === '23505') {
          const mapped = mapProductUniqueError(pgErr.constraint);
          return jsonError(c, 409, mapped.code, mapped.message);
        }
        throw err;
      }
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'DELETE',
    '/api/products/:id',
    CORE_ROUTE_POLICIES['DELETE /api/products/:id']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid product ID');
      }
      const productId = idParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const deleted = await deps.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(products)
          .where(
            and(
              eq(products.storeId, auth.storeId),
              eq(products.id, productId),
              isNull(products.deletedAt),
            ),
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return null;
        }

        const now = new Date();
        await tx
          .update(products)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(
              eq(products.storeId, auth.storeId),
              eq(products.id, existing.id),
            ),
          );

        await tx
          .update(productBarcodes)
          .set({ deletedAt: now })
          .where(
            and(
              eq(productBarcodes.storeId, auth.storeId),
              eq(productBarcodes.productId, existing.id),
              isNull(productBarcodes.deletedAt),
            ),
          );

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'product.deleted',
          entityType: 'product',
          entityId: existing.id,
          metadata: { sku: existing.sku, slug: existing.slug },
          ipAddress: clientIp,
        });

        return existing;
      });

      if (!deleted) {
        return jsonError(c, 404, 'PRODUCT_NOT_FOUND', 'Product not found');
      }

      return c.json({ ok: true }, 200);
    },
  );

  registerPolicyRoute(
    app,
    deps,
    'POST',
    '/api/products/:id/barcodes',
    CORE_ROUTE_POLICIES['POST /api/products/:id/barcodes']!,
    async (c) => {
      const auth = c.get('auth');
      const idParsed = uuidParamSchema.safeParse(c.req.param('id'));
      if (!idParsed.success) {
        return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid product ID');
      }
      const productId = idParsed.data;

      const bodyParsed = await parseJsonBody(c, addProductBarcodeRequestSchema);
      if (!bodyParsed.ok) return bodyParsed.response;
      const body = bodyParsed.data;

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      try {
        const result = await deps.db.transaction(async (tx) => {
          const [product] = await tx
            .select({ id: products.id })
            .from(products)
            .where(
              and(
                eq(products.storeId, auth.storeId),
                eq(products.id, productId),
                isNull(products.deletedAt),
              ),
            )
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

          if (body.isPrimary) {
            await tx
              .update(productBarcodes)
              .set({ isPrimary: false })
              .where(
                and(
                  eq(productBarcodes.storeId, auth.storeId),
                  eq(productBarcodes.productId, product.id),
                  isNull(productBarcodes.deletedAt),
                ),
              );
          }

          const normalizedPackQty = formatMilli(
            parseQuantityToMilli(body.packQuantity),
          );

          const [inserted] = await tx
            .insert(productBarcodes)
            .values({
              storeId: auth.storeId,
              productId: product.id,
              barcode: body.barcode,
              packQuantity: normalizedPackQty,
              isPrimary: body.isPrimary,
            })
            .returning();

          if (!inserted) {
            throw new Error('Barcode insert returned no row');
          }

          await writeAuditLog(tx, {
            storeId: auth.storeId,
            actorId: auth.userId,
            action: 'product_barcode.added',
            entityType: 'product_barcode',
            entityId: inserted.id,
            metadata: {
              productId: product.id,
              barcode: inserted.barcode,
              packQuantity: normalizedPackQty,
              isPrimary: inserted.isPrimary,
            },
            ipAddress: clientIp,
          });

          return { kind: 'ok' as const, barcode: inserted };
        });

        if (result.kind === 'error') {
          return result.response;
        }

        return c.json({ barcode: toProductBarcodeDto(result.barcode) }, 201);
      } catch (err) {
        const pgErr = extractPgError(err);
        if (pgErr.code === '23505') {
          return jsonError(
            c,
            409,
            'DUPLICATE_BARCODE',
            'Barcode already exists in this store',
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
    '/api/products/:id/barcodes/:barcodeId',
    CORE_ROUTE_POLICIES['DELETE /api/products/:id/barcodes/:barcodeId']!,
    async (c) => {
      const auth = c.get('auth');
      const productIdParsed = uuidParamSchema.safeParse(c.req.param('id'));
      const barcodeIdParsed = uuidParamSchema.safeParse(
        c.req.param('barcodeId'),
      );
      if (!productIdParsed.success || !barcodeIdParsed.success) {
        return jsonError(
          c,
          400,
          'VALIDATION_ERROR',
          'Invalid product ID or barcode ID',
        );
      }

      const clientIp = resolveClientIp(
        c.env?.incoming?.socket?.remoteAddress,
        c.req.header('x-forwarded-for'),
        deps.env.TRUSTED_PROXY_IPS,
      );

      const deleted = await deps.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(productBarcodes)
          .where(
            and(
              eq(productBarcodes.storeId, auth.storeId),
              eq(productBarcodes.productId, productIdParsed.data),
              eq(productBarcodes.id, barcodeIdParsed.data),
              isNull(productBarcodes.deletedAt),
            ),
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return null;
        }

        await tx
          .update(productBarcodes)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(productBarcodes.storeId, auth.storeId),
              eq(productBarcodes.id, existing.id),
            ),
          );

        await writeAuditLog(tx, {
          storeId: auth.storeId,
          actorId: auth.userId,
          action: 'product_barcode.deleted',
          entityType: 'product_barcode',
          entityId: existing.id,
          metadata: {
            productId: existing.productId,
            barcode: existing.barcode,
          },
          ipAddress: clientIp,
        });

        return existing;
      });

      if (!deleted) {
        return jsonError(c, 404, 'NOT_FOUND', 'Product barcode not found');
      }

      return c.json({ ok: true }, 200);
    },
  );
}
