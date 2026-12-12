import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '@kitstak/config/vitest/base';

/** Pure tests of the generator, the oracle and the runner. The database checks run in `test:matrix`. */
export default defineConfig({
  test: {
    ...sharedTestOptions,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.matrix.test.ts', 'node_modules/**'],
  },
});
