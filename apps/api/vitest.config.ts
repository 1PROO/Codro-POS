import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    globalSetup: ['./src/__tests__/global-setup.ts'],
    exclude: [
      ...configDefaults.exclude,
      'src/__tests__/simulator/store-day-large.test.ts',
    ],
  },
});
