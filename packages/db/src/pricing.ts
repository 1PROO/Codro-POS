import { and, eq, isNull } from 'drizzle-orm';
import type { ProductUnitType } from '@codro/shared';
import type { DbOrTx } from './client.ts';
import { products } from './schema.ts';

export class ProductNotFoundError extends Error {
  readonly code = 'PRODUCT_NOT_FOUND' as const;
  readonly productId: string;
  readonly storeId: string;

  constructor(productId: string, storeId: string) {
    super(
      `Active product "${productId}" was not found for store "${storeId}".`,
    );
    this.name = 'ProductNotFoundError';
    this.productId = productId;
    this.storeId = storeId;
  }
}

export interface CurrentPriceResult {
  sellingPricePiastres: bigint;
  vatRateBps: number;
  unitType: ProductUnitType;
}

/**
 * Single source of truth for resolving a product's current selling price,
 * scoped strictly by `store_id` and ignoring soft-deleted products.
 * Never returns `costPricePiastres`.
 */
export async function getCurrentPrice(
  productId: string,
  storeId: string,
  db: DbOrTx,
): Promise<CurrentPriceResult> {
  const [row] = await db
    .select({
      sellingPricePiastres: products.sellingPricePiastres,
      vatRateBps: products.vatRateBps,
      unitType: products.unitType,
    })
    .from(products)
    .where(
      and(
        eq(products.id, productId),
        eq(products.storeId, storeId),
        isNull(products.deletedAt),
      ),
    )
    .limit(1);

  if (!row) {
    throw new ProductNotFoundError(productId, storeId);
  }

  return {
    sellingPricePiastres: row.sellingPricePiastres,
    vatRateBps: row.vatRateBps,
    unitType: row.unitType,
  };
}
