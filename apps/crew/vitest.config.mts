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
    environment: 'node',
    // Every module is open in tests, as in local dev. Only the flag opens the plan gate (never
    // NODE_ENV), so it is set here; gate tests stub it to '0'.
    env: { ENTITLEMENTS_DEV_ALLOW_ALL: '1' },
    // Database tests share one local Postgres. Deleting a user alone takes over a second, because the
    // cascade visits every app's schema, so the 5 s default fails when another suite runs beside this one.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Loads .env.local so database tests can find DATABASE_URL (they skip when it is not reachable).
    setupFiles: ['src/test/setup-env.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // The configuration matrix runs on its own: `pnpm test:matrix` (vitest.matrix.config.mts).
    exclude: ['node_modules/**', '.next/**', '.next-*/**', 'src/**/*.matrix.test.ts'],
  },
});
