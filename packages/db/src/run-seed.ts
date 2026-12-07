import { and, asc, eq, isNull } from 'drizzle-orm';
import { createDb } from './client.ts';
import { requireDatabaseUrl } from './env-loader.ts';
import { stores, users } from './schema.ts';
import { assertSafeSeedEnvironment, seedDevStore } from './seed.ts';

async function main(): Promise<void> {
  const databaseUrl = requireDatabaseUrl();
  assertSafeSeedEnvironment(databaseUrl, process.env['NODE_ENV']);

  const conn = createDb(databaseUrl);
  try {
    const [store] = await conn.db
      .select({ id: stores.id, nameAr: stores.nameAr })
      .from(stores)
      .orderBy(asc(stores.createdAt))
      .limit(1);

    if (!store) {
      console.error(
        'No bootstrapped store/owner found. Run "pnpm bootstrap:owner" first.',
      );
      process.exit(1);
    }

    const [owner] = await conn.db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(
        and(
          eq(users.storeId, store.id),
          eq(users.role, 'owner'),
          eq(users.isActive, true),
          isNull(users.deletedAt),
        ),
      )
      .orderBy(asc(users.createdAt))
      .limit(1);

    if (!owner) {
      console.error(
        `No active owner user found for store "${store.nameAr}" (${store.id}). Run "pnpm bootstrap:owner" first.`,
      );
      process.exit(1);
    }

    const summary = await seedDevStore(conn.db, store.id, owner.id);
    console.log(
      `Seeded dev store "${store.nameAr}" (${store.id}): ` +
        `${summary.categoriesTotal} categories, ${summary.productsTotal} products, ` +
        `${summary.barcodesTotal} barcodes, ${summary.stockLevelsTotal} stock_levels, ` +
        `${summary.stockMovementsAdded} new stock_movements, ${summary.scaleConfigsTotal} scale_barcode_configs.`,
    );
  } finally {
    await conn.close();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
