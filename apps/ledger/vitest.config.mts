import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** `.mts` (not `.ts`): the package is CommonJS, and Vite warns about ESM configs loaded as CJS. */
const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      // `server-only` throws outside a React Server Component bundle; unit tests import server modules directly.
      'server-only': path.resolve(root, 'src/test/server-only-stub.ts'),
    },
  },
  test: {
    restoreMocks: true,
    passWithNoTests: true,
    // Every module is open in tests, as in local dev. Only the flag opens the plan gate (never
    // NODE_ENV), so it is set here; gate tests stub it to '0'.
    env: { ENTITLEMENTS_DEV_ALLOW_ALL: '1' },
    // Removing a throwaway org or person cascades through every app's tables on the shared local
    // database, which takes seconds when other suites run beside this one.
    testTimeout: 20_000,
    hookTimeout: 60_000,
    environment: 'node',
    // Loads .env.local so database tests can find DATABASE_URL (they skip when it is not reachable).
    setupFiles: ['src/test/setup-env.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // The configuration matrix runs on its own: `pnpm test:matrix` (vitest.matrix.config.mts).
    exclude: ['node_modules/**', '.next/**', '.next-*/**', 'src/**/*.matrix.test.ts'],
  },
});
