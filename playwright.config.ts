import { defineConfig, devices } from '@playwright/test';

const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const testDatabaseUrl =
  process.env['TEST_DATABASE_URL'] ||
  'postgres://pos:pos@localhost:5432/pos_test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:5174',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `${pnpmCmd} --filter @codro/api start`,
      url: 'http://127.0.0.1:3002/api/health',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: testDatabaseUrl,
        API_HOST: '127.0.0.1',
        API_PORT: '3002',
        CORS_ORIGIN: 'http://localhost:5174',
        SESSION_COOKIE_SECURE: 'true',
        SESSION_COOKIE_SAME_SITE: 'Lax',
      },
    },
    {
      command: `${pnpmCmd} --filter @codro/web dev`,
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      env: {
        VITE_PORT: '5174',
        VITE_API_TARGET: 'http://127.0.0.1:3002',
      },
    },
  ],
});
