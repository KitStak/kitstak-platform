import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '@kitstak/config/vitest/base';

export default defineConfig({
  test: {
    ...sharedTestOptions,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // These tests read every app's source from disk, which takes several times longer on a busy CI
    // runner than the 5 second default allows (F-139).
    testTimeout: 30_000,
  },
});
