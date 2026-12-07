import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hashPassword } from '../../apps/api/src/lib/password.ts';
import {
  createDb,
  type Database,
  type DbConnection,
} from '../../packages/db/src/client.ts';
import {
  saleItems,
  salePayments,
  sales,
  shifts,
  stores,
  users,
  type SaleItemRow,
  type SaleRow,
  type ShiftRow,
  type StoreRow,
  type UserRow,
} from '../../packages/db/src/schema.ts';
import { initializeStore } from '../../packages/db/src/store-init.ts';
import {
  calculateLineTotalPiastres,
  formatMilli,
  parseQuantityToMilli,
  type UserRole,
} from '../../packages/shared/src/index.ts';

export const E2E_DEFAULT_PASSWORD = 'Password123!';

export const E2E_USERS = {
  owner: {
    username: 'owner',
    fullName: 'أحمد المالك',
    role: 'owner' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
  manager: {
    username: 'manager',
    fullName: 'محمود المدير',
    role: 'manager' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
  cashier: {
    username: 'cashier',
    fullName: 'سارة الكاشير',
    role: 'cashier' as const,
    password: E2E_DEFAULT_PASSWORD,
  },
} as const;

export interface SeededE2eContext {
  store: StoreRow;
  users: {
    owner: UserRow;
    manager: UserRow;
    cashier: UserRow;
  };
}

export interface E2eUserRecord {
  id: string;
  store_id: string;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  deleted_at: Date | null;
}

export interface E2eSessionRecord {
  id: string;
  store_id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
}

export interface E2eAuditLogRecord {
  id: string;
  store_id: string;
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  metadata: Record<string, unknown>;
  created_at: Date;
}

let cachedConnection: DbConnection | null = null;
let migrationsApplied = false;
let cachedDefaultHash: string | null = null;

function findRepoRoot(startDir = process.cwd()): string {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not locate repository root (pnpm-workspace.yaml not found from ${startDir}).`,
      );
    }
    current = parent;
  }
}

function loadRootEnvIfPresent(): void {
  const repoRoot = findRepoRoot();
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) {
    return;
  }

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Resolves the E2E database URL and enforces the `*_test` suffix guard so
 * test helpers can never truncate development or production databases.
 */
export function resolveE2eDatabaseUrl(): string {
  loadRootEnvIfPresent();
  const url =
    process.env['TEST_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    'postgres://pos:pos@localhost:5432/pos_test';

  const parsed = new URL(url);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run E2E tests against non-test database "${dbName}". Set TEST_DATABASE_URL to a *_test database.`,
    );
  }
  return url;
}

function getConnection(): DbConnection {
  if (!cachedConnection) {
    cachedConnection = createDb(resolveE2eDatabaseUrl());
  }
  return cachedConnection;
}

export function getTestDb(): Database {
  return getConnection().db;
}

export async function closeTestDb(): Promise<void> {
  if (cachedConnection) {
    await cachedConnection.close();
    cachedConnection = null;
  }
}

async function getDefaultPasswordHash(): Promise<string> {
  if (!cachedDefaultHash) {
    cachedDefaultHash = await hashPassword(E2E_DEFAULT_PASSWORD);
  }
  return cachedDefaultHash;
}

function applyMigrationsOnce(databaseUrl: string): void {
  if (migrationsApplied) return;
  const repoRoot = findRepoRoot();
  if (process.platform === 'win32') {
    execFileSync(
      'cmd.exe',
      ['/c', 'pnpm.cmd', '--filter', '@codro/db', 'db:migrate'],
      {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        stdio: 'pipe',
      },
    );
  } else {
    execFileSync('pnpm', ['--filter', '@codro/db', 'db:migrate'], {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
  }
  migrationsApplied = true;
}

/**
 * Applies pending migrations once per worker, truncates all store-scoped
 * tables, and seeds a clean store with owner, manager, and cashier accounts.
 */
export async function resetE2eDb(): Promise<SeededE2eContext> {
  const databaseUrl = resolveE2eDatabaseUrl();
  applyMigrationsOnce(databaseUrl);

  const { db, pool } = getConnection();
  await pool.query('TRUNCATE TABLE stores RESTART IDENTITY CASCADE');

  const [store] = await db
    .insert(stores)
    .values({
      nameAr: 'سوبر ماركت كودرو',
      nameEn: 'Codro Supermarket',
    })
    .returning();
  if (!store) {
    throw new Error('Failed to seed E2E store');
  }

  await initializeStore(db, store.id);

  const passwordHash = await getDefaultPasswordHash();
  const insertedUsers = await db
    .insert(users)
    .values([
      {
        storeId: store.id,
        username: E2E_USERS.owner.username,
        fullName: E2E_USERS.owner.fullName,
        role: E2E_USERS.owner.role,
        passwordHash,
      },
      {
        storeId: store.id,
        username: E2E_USERS.manager.username,
        fullName: E2E_USERS.manager.fullName,
        role: E2E_USERS.manager.role,
        passwordHash,
      },
      {
        storeId: store.id,
        username: E2E_USERS.cashier.username,
        fullName: E2E_USERS.cashier.fullName,
        role: E2E_USERS.cashier.role,
        passwordHash,
      },
    ])
    .returning();

  const owner = insertedUsers.find((u) => u.role === 'owner');
  const manager = insertedUsers.find((u) => u.role === 'manager');
  const cashier = insertedUsers.find((u) => u.role === 'cashier');

  if (!owner || !manager || !cashier) {
    throw new Error('Failed to seed default E2E users');
  }

  return {
    store,
    users: { owner, manager, cashier },
  };
}

export async function seedExtraUser(params: {
  storeId: string;
  username: string;
  fullName: string;
  role: UserRole;
  password?: string;
  isActive?: boolean;
}): Promise<UserRow> {
  const db = getTestDb();
  const passwordHash =
    params.password && params.password !== E2E_DEFAULT_PASSWORD
      ? await hashPassword(params.password)
      : await getDefaultPasswordHash();

  const [user] = await db
    .insert(users)
    .values({
      storeId: params.storeId,
      username: params.username,
      fullName: params.fullName,
      role: params.role,
      passwordHash,
      isActive: params.isActive ?? true,
    })
    .returning();
  if (!user) {
    throw new Error(`Failed to seed user "${params.username}"`);
  }
  return user;
}

export async function findUserByUsername(
  storeId: string,
  username: string,
): Promise<E2eUserRecord | null> {
  const { pool } = getConnection();
  const result = await pool.query<E2eUserRecord>(
    `SELECT id, store_id, username, full_name, role, is_active, deleted_at
     FROM users
     WHERE store_id = $1 AND username = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [storeId, username],
  );
  return result.rows[0] ?? null;
}

export async function listStoreUsers(
  storeId: string,
): Promise<E2eUserRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<E2eUserRecord>(
    `SELECT id, store_id, username, full_name, role, is_active, deleted_at
     FROM users
     WHERE store_id = $1 AND deleted_at IS NULL
     ORDER BY created_at ASC`,
    [storeId],
  );
  return result.rows;
}

export async function listActiveSessionsForUser(
  storeId: string,
  userId: string,
): Promise<E2eSessionRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<E2eSessionRecord>(
    `SELECT id, store_id, user_id, expires_at, revoked_at
     FROM sessions
     WHERE store_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [storeId, userId],
  );
  return result.rows;
}

export async function listAuditLogsForStore(
  storeId: string,
  action?: string,
): Promise<E2eAuditLogRecord[]> {
  const { pool } = getConnection();
  if (action) {
    const result = await pool.query<E2eAuditLogRecord>(
      `SELECT id, store_id, actor_id, action, entity_type, entity_id, metadata, created_at
       FROM audit_logs
       WHERE store_id = $1 AND action = $2
       ORDER BY created_at DESC`,
      [storeId, action],
    );
    return result.rows;
  }

  const result = await pool.query<E2eAuditLogRecord>(
    `SELECT id, store_id, actor_id, action, entity_type, entity_id, metadata, created_at
     FROM audit_logs
     WHERE store_id = $1
     ORDER BY created_at DESC`,
    [storeId],
  );
  return result.rows;
}

export interface E2eProductRecord {
  id: string;
  storeId: string;
  sku: string;
  nameAr: string;
  soldBy: string;
  unitType: string;
  costPricePiastres: bigint;
  sellingPricePiastres: bigint;
}

export interface E2eProductBarcodeRecord {
  id: string;
  storeId: string;
  productId: string;
  barcode: string;
  packQuantity: string;
  isPrimary: boolean;
}

export interface E2eStockLevelRecord {
  id: string;
  storeId: string;
  productId: string;
  quantity: string;
}

export interface E2eStockMovementRecord {
  id: string;
  storeId: string;
  productId: string;
  movementType: string;
  quantityDelta: string;
  quantityBefore: string;
  quantityAfter: string;
  unitCostPiastres: bigint | null;
  referenceType: string;
  referenceId: string;
  reason: string | null;
}

export async function findProductBySku(
  storeId: string,
  sku: string,
): Promise<E2eProductRecord | null> {
  const { pool } = getConnection();
  const result = await pool.query<{
    id: string;
    store_id: string;
    sku: string;
    name_ar: string;
    sold_by: string;
    unit_type: string;
    cost_price_piastres: string;
    selling_price_piastres: string;
  }>(
    `SELECT id, store_id, sku, name_ar, sold_by, unit_type, cost_price_piastres, selling_price_piastres
     FROM products
     WHERE store_id = $1 AND sku = $2 AND deleted_at IS NULL
     LIMIT 1`,
    [storeId, sku],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    storeId: row.store_id,
    sku: row.sku,
    nameAr: row.name_ar,
    soldBy: row.sold_by,
    unitType: row.unit_type,
    costPricePiastres: BigInt(row.cost_price_piastres),
    sellingPricePiastres: BigInt(row.selling_price_piastres),
  };
}

export async function listProductBarcodesForProduct(
  storeId: string,
  productId: string,
): Promise<E2eProductBarcodeRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<{
    id: string;
    store_id: string;
    product_id: string;
    barcode: string;
    pack_quantity: string;
    is_primary: boolean;
  }>(
    `SELECT id, store_id, product_id, barcode, pack_quantity, is_primary
     FROM product_barcodes
     WHERE store_id = $1 AND product_id = $2 AND deleted_at IS NULL
     ORDER BY created_at ASC`,
    [storeId, productId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    storeId: row.store_id,
    productId: row.product_id,
    barcode: row.barcode,
    packQuantity: row.pack_quantity,
    isPrimary: row.is_primary,
  }));
}

export async function getStockLevelForProduct(
  storeId: string,
  productId: string,
): Promise<E2eStockLevelRecord | null> {
  const { pool } = getConnection();
  const result = await pool.query<{
    id: string;
    store_id: string;
    product_id: string;
    quantity: string;
  }>(
    `SELECT id, store_id, product_id, quantity
     FROM stock_levels
     WHERE store_id = $1 AND product_id = $2
     LIMIT 1`,
    [storeId, productId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    storeId: row.store_id,
    productId: row.product_id,
    quantity: row.quantity,
  };
}

export async function listStockMovementsForProduct(
  storeId: string,
  productId: string,
): Promise<E2eStockMovementRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<{
    id: string;
    store_id: string;
    product_id: string;
    movement_type: string;
    quantity_delta: string;
    quantity_before: string;
    quantity_after: string;
    unit_cost_piastres: string | null;
    reference_type: string;
    reference_id: string;
    reason: string | null;
  }>(
    `SELECT id, store_id, product_id, movement_type, quantity_delta, quantity_before, quantity_after,
            unit_cost_piastres, reference_type, reference_id, reason
     FROM stock_movements
     WHERE store_id = $1 AND product_id = $2
     ORDER BY created_at ASC`,
    [storeId, productId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    storeId: row.store_id,
    productId: row.product_id,
    movementType: row.movement_type,
    quantityDelta: row.quantity_delta,
    quantityBefore: row.quantity_before,
    quantityAfter: row.quantity_after,
    unitCostPiastres:
      row.unit_cost_piastres !== null ? BigInt(row.unit_cost_piastres) : null,
    referenceType: row.reference_type,
    referenceId: row.reference_id,
    reason: row.reason,
  }));
}

export interface SeedHistoricalSaleSnapshotParams {
  storeId: string;
  cashierId: string;
  productId: string;
  productNameAr: string;
  barcode?: string | null;
  quantity: string;
  unitPricePiastres: bigint;
  unitCostPiastres: bigint;
  invoiceNumber?: bigint;
}

export async function seedHistoricalSaleSnapshot(
  params: SeedHistoricalSaleSnapshotParams,
): Promise<{ shift: ShiftRow; sale: SaleRow; saleItem: SaleItemRow }> {
  const db = getTestDb();
  const qtyMilli = parseQuantityToMilli(params.quantity);
  const qtyFormatted = formatMilli(qtyMilli);
  const lineTotalPiastres = calculateLineTotalPiastres(
    qtyMilli,
    params.unitPricePiastres,
  );
  const lineCostPiastres = calculateLineTotalPiastres(
    qtyMilli,
    params.unitCostPiastres,
  );
  const lineProfitPiastres = lineTotalPiastres - lineCostPiastres;
  const now = new Date();
  const openingCash = 10_000n;

  return db.transaction(async (tx) => {
    const [shift] = await tx
      .insert(shifts)
      .values({
        storeId: params.storeId,
        cashierId: params.cashierId,
        status: 'closed',
        openedAt: now,
        closedAt: now,
        openingCashPiastres: openingCash,
        expectedCashPiastres: openingCash + lineTotalPiastres,
        countedCashPiastres: openingCash + lineTotalPiastres,
        cashDifferencePiastres: 0n,
      })
      .returning();

    if (!shift) {
      throw new Error('Failed to seed historical shift');
    }

    const [sale] = await tx
      .insert(sales)
      .values({
        storeId: params.storeId,
        shiftId: shift.id,
        cashierId: params.cashierId,
        invoiceNumber: params.invoiceNumber ?? 1n,
        idempotencyKey: `e2e-hist-${crypto.randomUUID()}`,
        status: 'completed',
        paymentMethod: 'cash',
        subtotalPiastres: lineTotalPiastres,
        discountPiastres: 0n,
        vatTotalPiastres: 0n,
        totalPiastres: lineTotalPiastres,
        paidPiastres: lineTotalPiastres,
        changePiastres: 0n,
        totalCostPiastres: lineCostPiastres,
        grossProfitPiastres: lineProfitPiastres,
      })
      .returning();

    if (!sale) {
      throw new Error('Failed to seed historical sale');
    }

    const [saleItem] = await tx
      .insert(saleItems)
      .values({
        storeId: params.storeId,
        saleId: sale.id,
        productId: params.productId,
        productNameSnapshotAr: params.productNameAr,
        barcodeSnapshot: params.barcode ?? null,
        quantity: qtyFormatted,
        unitPricePiastres: params.unitPricePiastres,
        unitCostPiastres: params.unitCostPiastres,
        discountPiastres: 0n,
        vatRateBps: 0,
        vatAmountPiastres: 0n,
        lineTotalPiastres,
        lineCostPiastres,
        lineProfitPiastres,
      })
      .returning();

    if (!saleItem) {
      throw new Error('Failed to seed historical sale item');
    }

    await tx.insert(salePayments).values({
      storeId: params.storeId,
      saleId: sale.id,
      method: 'cash',
      amountPiastres: lineTotalPiastres,
    });

    return { shift, sale, saleItem };
  });
}

export interface E2eSaleItemRecord {
  id: string;
  storeId: string;
  saleId: string;
  productId: string;
  quantity: string;
  unitPricePiastres: bigint;
  unitCostPiastres: bigint;
  lineTotalPiastres: bigint;
  lineCostPiastres: bigint;
  lineProfitPiastres: bigint;
}

export async function listSaleItemsForSale(
  storeId: string,
  saleId: string,
): Promise<E2eSaleItemRecord[]> {
  const { pool } = getConnection();
  const result = await pool.query<{
    id: string;
    store_id: string;
    sale_id: string;
    product_id: string;
    quantity: string;
    unit_price_piastres: string;
    unit_cost_piastres: string;
    line_total_piastres: string;
    line_cost_piastres: string;
    line_profit_piastres: string;
  }>(
    `SELECT id, store_id, sale_id, product_id, quantity,
            unit_price_piastres, unit_cost_piastres,
            line_total_piastres, line_cost_piastres, line_profit_piastres
     FROM sale_items
     WHERE store_id = $1 AND sale_id = $2
     ORDER BY created_at ASC`,
    [storeId, saleId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    storeId: row.store_id,
    saleId: row.sale_id,
    productId: row.product_id,
    quantity: row.quantity,
    unitPricePiastres: BigInt(row.unit_price_piastres),
    unitCostPiastres: BigInt(row.unit_cost_piastres),
    lineTotalPiastres: BigInt(row.line_total_piastres),
    lineCostPiastres: BigInt(row.line_cost_piastres),
    lineProfitPiastres: BigInt(row.line_profit_piastres),
  }));
}
