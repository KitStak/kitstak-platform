/**
 * Node-only half of the instrumentation hook (kept apart so the Edge bundle never sees the database).
 * Tops the seeded demo workspaces up shortly after `next dev` starts, then every half hour.
 */
const FIRST_RUN_DELAY_MS = 15_000;
const EVERY_MS = 30 * 60_000;

const GUARD = Symbol.for('kitstak.crew.demoDayTimer');
type GuardedGlobal = typeof globalThis & { [GUARD]?: boolean };

async function runOnce(): Promise<void> {
  try {
    const { topUpAllDemoDays } = await import('./server/db/seed/demo-day');
    const results = await topUpAllDemoDays();
    const stored = results.reduce((sum, row) => sum + row.punches, 0);
    if (stored > 0) process.stdout.write(`crew demo day: ${stored} punches stored\n`);
  } catch (error: unknown) {
    process.stderr.write(`crew demo day failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/** Starts once per process (hot reloads call register again). */
export function startDemoDayTimer(): void {
  const scope = globalThis as GuardedGlobal;
  if (scope[GUARD]) return;
  scope[GUARD] = true;
  setTimeout(() => {
    void runOnce();
    setInterval(() => void runOnce(), EVERY_MS).unref();
  }, FIRST_RUN_DELAY_MS).unref();
}
