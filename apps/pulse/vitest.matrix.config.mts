import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * The configuration matrix (T-07, docs/architecture/CONFIGURATION_MATRIX.md): `*.matrix.test.ts`
 * against DATABASE_URL, apart from `pnpm test` so CI runs it as its own job. The runner stubs
 * ENTITLEMENTS_DEV_ALLOW_ALL to 0 for every check; the 1 here only matches the other configs.
 */
const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      'server-only': path.resolve(root, 'src/test/server-only-stub.ts'),
    },
  },
  test: {
    restoreMocks: true,
    environment: 'node',
    env: { ENTITLEMENTS_DEV_ALLOW_ALL: '1' },
    setupFiles: ['src/test/setup-env.ts'],
    include: ['src/**/*.matrix.test.ts'],
    exclude: ['node_modules/**', '.next/**', '.next-*/**'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
