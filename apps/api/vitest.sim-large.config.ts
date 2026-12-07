import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    globalSetup: ['./src/__tests__/global-setup.ts'],
    include: ['src/__tests__/simulator/store-day-large.test.ts'],
    testTimeout: 300_000,
  },
});
