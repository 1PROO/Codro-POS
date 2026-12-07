import { runMigrations } from '@codro/db';

export function resolveTestDatabaseUrl(): string {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    process.env['DATABASE_URL'] ??
    'postgres://pos:pos@localhost:5432/pos_test';

  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run API tests against non-test database "${dbName}". Set TEST_DATABASE_URL to a *_test database.`,
    );
  }
  return url;
}

export async function setup(): Promise<void> {
  const databaseUrl = resolveTestDatabaseUrl();
  await runMigrations(databaseUrl);
}
