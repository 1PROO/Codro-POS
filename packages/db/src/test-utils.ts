import { sql } from 'drizzle-orm';
import type { Database } from './client.ts';
import {
  categories,
  posTerminals,
  products,
  sales,
  shifts,
  stores,
  users,
  type CategoryRow,
  type PosTerminalRow,
  type ProductRow,
  type SaleRow,
  type ShiftRow,
  type StoreRow,
  type UserRow,
} from './schema.ts';

export function getTestDatabaseUrl(): string {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    'postgres://pos:pos@localhost:5432/pos_test';
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run DB tests against non-test database "${dbName}".`,
    );
  }
  return url;
}

export function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null) {
    const rec = error as { code?: unknown; cause?: unknown };
    if (typeof rec.code === 'string') return rec.code;
    if (typeof rec.cause === 'object' && rec.cause !== null) {
      const cause = rec.cause as { code?: unknown };
      if (typeof cause.code === 'string') return cause.code;
    }
  }
  return undefined;
}

export async function expectPgErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  const actualCode = getPgErrorCode(caught);
  if (actualCode !== expectedCode) {
    throw new Error(
      `Expected Postgres error code ${expectedCode}, got ${String(actualCode)} (error: ${String(caught)})`,
    );
  }
}

export async function truncateAll(db: Database): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE stores CASCADE`);
}

export async function insertStore(
  db: Database,
  nameAr = 'متجر الاختبار',
): Promise<StoreRow> {
  const [row] = await db.insert(stores).values({ nameAr }).returning();
  if (!row) throw new Error('Expected store row');
  return row;
}

export async function insertUser(
  db: Database,
  storeId: string,
  username = 'user1',
  role: 'owner' | 'manager' | 'cashier' = 'cashier',
): Promise<UserRow> {
  const [row] = await db
    .insert(users)
    .values({
      storeId,
      username,
      fullName: `User ${username}`,
      role,
      passwordHash: 'argon2id-test-hash',
    })
    .returning();
  if (!row) throw new Error('Expected user row');
  return row;
}

export async function insertCategory(
  db: Database,
  storeId: string,
  slug = 'cat-1',
): Promise<CategoryRow> {
  const [row] = await db
    .insert(categories)
    .values({
      storeId,
      nameAr: 'تصنيف',
      slug,
    })
    .returning();
  if (!row) throw new Error('Expected category row');
  return row;
}

export async function insertProduct(
  db: Database,
  storeId: string,
  opts: {
    sku?: string;
    slug?: string;
    categoryId?: string | null;
    soldBy?: 'unit' | 'weight';
    unitType?: 'piece' | 'kg' | 'g';
    sellingPricePiastres?: bigint;
    costPricePiastres?: bigint;
    vatRateBps?: number;
    deletedAt?: Date | null;
  } = {},
): Promise<ProductRow> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const [row] = await db
    .insert(products)
    .values({
      storeId,
      categoryId: opts.categoryId ?? null,
      sku: opts.sku ?? `SKU-${suffix}`,
      slug: opts.slug ?? `slug-${suffix}`,
      nameAr: 'منتج اختبار',
      soldBy: opts.soldBy ?? 'unit',
      unitType: opts.unitType ?? 'piece',
      costPricePiastres: opts.costPricePiastres ?? 1000n,
      sellingPricePiastres: opts.sellingPricePiastres ?? 1500n,
      vatRateBps: opts.vatRateBps ?? 0,
      deletedAt: opts.deletedAt ?? null,
    })
    .returning();
  if (!row) throw new Error('Expected product row');
  return row;
}

export async function insertTerminal(
  db: Database,
  storeId: string,
  deviceCode = 'TERM-1',
): Promise<PosTerminalRow> {
  const [row] = await db
    .insert(posTerminals)
    .values({ storeId, name: 'كاشير 1', deviceCode })
    .returning();
  if (!row) throw new Error('Expected terminal row');
  return row;
}

export async function insertShift(
  db: Database,
  storeId: string,
  cashierId: string,
  opts: { terminalId?: string | null; status?: 'open' | 'closed' } = {},
): Promise<ShiftRow> {
  const [row] = await db
    .insert(shifts)
    .values({
      storeId,
      terminalId: opts.terminalId ?? null,
      cashierId,
      status: opts.status ?? 'open',
      openingCashPiastres: 10000n,
    })
    .returning();
  if (!row) throw new Error('Expected shift row');
  return row;
}

export async function insertSale(
  db: Database,
  storeId: string,
  shiftId: string,
  cashierId: string,
  opts: {
    terminalId?: string | null;
    invoiceNumber?: bigint;
    idempotencyKey?: string;
  } = {},
): Promise<SaleRow> {
  const [row] = await db
    .insert(sales)
    .values({
      storeId,
      shiftId,
      terminalId: opts.terminalId ?? null,
      cashierId,
      invoiceNumber: opts.invoiceNumber ?? 1n,
      idempotencyKey: opts.idempotencyKey ?? `idem-${Math.random()}`,
      status: 'completed',
      paymentMethod: 'cash',
      subtotalPiastres: 1500n,
      discountPiastres: 0n,
      vatTotalPiastres: 0n,
      totalPiastres: 1500n,
      paidPiastres: 2000n,
      changePiastres: 500n,
      totalCostPiastres: 1000n,
      grossProfitPiastres: 500n,
    })
    .returning();
  if (!row) throw new Error('Expected sale row');
  return row;
}
