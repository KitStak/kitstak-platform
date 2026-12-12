import path from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

/**
 * The configuration matrix (T-07, docs/architecture/CONFIGURATION_MATRIX.md): `tests/matrix`
 * against DATABASE_URL, apart from `pnpm test` so CI runs it as its own job. The runner stubs
 * ENTITLEMENTS_DEV_ALLOW_ALL to 0 for every check; the 1 here only matches the other config.
 */
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${path.join(root, 'src')}/` },
      { find: /^server-only$/, replacement: path.join(root, 'tests/setup/empty-module.ts') },
    ],
  },
  test: {
    environment: 'node',
    include: ['tests/matrix/**/*.matrix.test.ts'],
    setupFiles: ['tests/setup/vitest.setup.ts'],
    env: { ENTITLEMENTS_DEV_ALLOW_ALL: '1' },
    restoreMocks: true,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
