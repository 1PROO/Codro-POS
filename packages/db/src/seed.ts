import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from './client.ts';
import {
  categories,
  productBarcodes,
  products,
  scaleBarcodeConfigs,
  stockLevels,
  stockMovements,
} from './schema.ts';
import { SEED_CATEGORIES, SEED_PRODUCTS } from './seed-data.ts';
import { initializeStore } from './store-init.ts';

export interface SeedSummary {
  categoriesTotal: number;
  productsTotal: number;
  barcodesTotal: number;
  stockLevelsTotal: number;
  stockMovementsAdded: number;
  scaleConfigsTotal: number;
}

/**
 * Safety guard preventing `db:seed` from ever executing in production or
 * against any database whose name does not end with `_dev` or `_test`.
 */
export function assertSafeSeedEnvironment(
  databaseUrl: string,
  nodeEnv: string | undefined,
): void {
  if (nodeEnv === 'production') {
    throw new Error(
      'Refusing to run db:seed when NODE_ENV=production. Seed is strictly for development/test.',
    );
  }

  let dbName: string;
  try {
    const parsed = new URL(databaseUrl);
    dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  } catch {
    throw new Error(
      'Refusing to run db:seed: DATABASE_URL is not a valid URL.',
    );
  }

  if (!dbName.endsWith('_dev') && !dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run db:seed against database "${dbName}". Database name must end with "_dev" or "_test".`,
    );
  }
}

/**
 * Idempotently populates demo supermarket data for a single store.
 * Safe to invoke multiple times without creating duplicate categories,
 * products, barcodes, stock levels, initial movements, or scale configs.
 */
export async function seedDevStore(
  db: Database,
  storeId: string,
  actorUserId: string,
): Promise<SeedSummary> {
  return db.transaction(async (tx) => {
    await initializeStore(tx, storeId);

    await tx
      .insert(categories)
      .values(
        SEED_CATEGORIES.map((cat) => ({
          storeId,
          slug: cat.slug,
          nameAr: cat.nameAr,
          nameEn: cat.nameEn,
          sortOrder: cat.sortOrder,
        })),
      )
      .onConflictDoNothing();

    const activeCategories = await tx
      .select({ id: categories.id, slug: categories.slug })
      .from(categories)
      .where(
        and(eq(categories.storeId, storeId), isNull(categories.deletedAt)),
      );

    const categoryBySlug = new Map(
      activeCategories.map((cat) => [cat.slug, cat.id]),
    );

    await tx
      .insert(products)
      .values(
        SEED_PRODUCTS.map((prod) => {
          const categoryId = categoryBySlug.get(prod.categorySlug);
          if (!categoryId) {
            throw new Error(
              `Missing seeded category for slug "${prod.categorySlug}".`,
            );
          }
          return {
            storeId,
            categoryId,
            sku: prod.sku,
            slug: prod.slug,
            nameAr: prod.nameAr,
            nameEn: prod.nameEn,
            description: prod.description,
            images: [],
            isPublished: prod.isPublished,
            soldBy: prod.soldBy,
            unitType: prod.unitType,
            costPricePiastres: prod.costPricePiastres,
            sellingPricePiastres: prod.sellingPricePiastres,
            trackInventory: true,
            lowStockThreshold: prod.lowStockThreshold,
            vatRateBps: 0,
          };
        }),
      )
      .onConflictDoNothing();

    const activeProducts = await tx
      .select({
        id: products.id,
        sku: products.sku,
        costPricePiastres: products.costPricePiastres,
      })
      .from(products)
      .where(and(eq(products.storeId, storeId), isNull(products.deletedAt)));

    const productBySku = new Map(activeProducts.map((p) => [p.sku, p]));

    const barcodeRows: Array<{
      storeId: string;
      productId: string;
      barcode: string;
      packQuantity: string;
      isPrimary: boolean;
    }> = [];

    const stockRows: Array<{
      storeId: string;
      productId: string;
      quantity: string;
      costPricePiastres: bigint;
    }> = [];

    for (const def of SEED_PRODUCTS) {
      const prod = productBySku.get(def.sku);
      if (!prod) {
        throw new Error(`Missing seeded product for SKU "${def.sku}".`);
      }

      barcodeRows.push({
        storeId,
        productId: prod.id,
        barcode: def.primaryBarcode,
        packQuantity: '1.000',
        isPrimary: true,
      });

      if (def.extraPackBarcodes) {
        for (const pack of def.extraPackBarcodes) {
          barcodeRows.push({
            storeId,
            productId: prod.id,
            barcode: pack.barcode,
            packQuantity: pack.packQuantity,
            isPrimary: false,
          });
        }
      }

      stockRows.push({
        storeId,
        productId: prod.id,
        quantity: def.initialStock,
        costPricePiastres: prod.costPricePiastres,
      });
    }

    await tx.insert(productBarcodes).values(barcodeRows).onConflictDoNothing();

    const insertedStock = await tx
      .insert(stockLevels)
      .values(
        stockRows.map((row) => ({
          storeId: row.storeId,
          productId: row.productId,
          quantity: row.quantity,
        })),
      )
      .onConflictDoNothing({
        target: [stockLevels.storeId, stockLevels.productId],
      })
      .returning({
        productId: stockLevels.productId,
        quantity: stockLevels.quantity,
      });

    if (insertedStock.length > 0) {
      const costByProductId = new Map(
        stockRows.map((row) => [row.productId, row.costPricePiastres]),
      );

      await tx.insert(stockMovements).values(
        insertedStock.map((sl) => ({
          storeId,
          productId: sl.productId,
          movementType: 'adjustment' as const,
          quantityDelta: sl.quantity,
          quantityBefore: '0.000',
          quantityAfter: sl.quantity,
          unitCostPiastres: costByProductId.get(sl.productId) ?? null,
          referenceType: 'dev_seed',
          referenceId: sl.productId,
          reason: 'Initial dev seed stock',
          createdBy: actorUserId,
        })),
      );
    }

    await tx
      .insert(scaleBarcodeConfigs)
      .values({
        storeId,
        name: 'DEMO - Generic EAN-13 Weight Scale (NOT a real store format)',
        prefix: '20',
        barcodeLength: 13,
        productCodeLength: 5,
        valueType: 'weight',
        valueLength: 5,
        valueDecimals: 3,
        hasCheckDigit: true,
        isActive: true,
      })
      .onConflictDoNothing();

    const activeBarcodes = await tx
      .select({ id: productBarcodes.id })
      .from(productBarcodes)
      .where(
        and(
          eq(productBarcodes.storeId, storeId),
          isNull(productBarcodes.deletedAt),
        ),
      );

    const allStockLevels = await tx
      .select({ id: stockLevels.id })
      .from(stockLevels)
      .where(eq(stockLevels.storeId, storeId));

    const activeScaleConfigs = await tx
      .select({ id: scaleBarcodeConfigs.id })
      .from(scaleBarcodeConfigs)
      .where(
        and(
          eq(scaleBarcodeConfigs.storeId, storeId),
          eq(scaleBarcodeConfigs.isActive, true),
        ),
      );

    return {
      categoriesTotal: activeCategories.length,
      productsTotal: activeProducts.length,
      barcodesTotal: activeBarcodes.length,
      stockLevelsTotal: allStockLevels.length,
      stockMovementsAdded: insertedStock.length,
      scaleConfigsTotal: activeScaleConfigs.length,
    };
  });
}
