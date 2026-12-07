import { requireDatabaseUrl } from './env-loader.ts';
import { runMigrations } from './migrate.ts';

async function main(): Promise<void> {
  const databaseUrl = requireDatabaseUrl();
  await runMigrations(databaseUrl);
  console.log('Database migrations applied successfully.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
