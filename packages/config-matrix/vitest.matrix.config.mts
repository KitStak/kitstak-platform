import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '@kitstak/config/vitest/base';

/** The database half of the package: the fixture rows read back as the states they stand for. */
export default defineConfig({
  test: {
    ...sharedTestOptions,
    environment: 'node',
    include: ['src/**/*.matrix.test.ts'],
    // The isolation suite rehearses DDL while the fixture suite deletes tenant rows.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
