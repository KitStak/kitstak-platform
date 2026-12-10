/**
 * Next.js instrumentation hook: runs once per server instance before requests.
 *
 * In `next dev` only, it starts the demo day timer (src/server/db/seed/demo-day.ts) so the seeded
 * workspaces roll forward on their own: yesterday's clock outs land, today's crew clocks in, the
 * attendance rollover works the new days. Never in production, never on Vercel, off with
 * CREW_DEMO_DAY=0. The Node-only work sits behind a dynamic import so it never enters the Edge bundle.
 */

export function shouldRunDemoDay(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    env.NEXT_RUNTIME === 'nodejs' &&
    env.NODE_ENV === 'development' &&
    env.CREW_DEMO_DAY !== '0' &&
    !env.VERCEL
  );
}

export async function register(): Promise<void> {
  if (!shouldRunDemoDay(process.env)) return;
  const { startDemoDayTimer } = await import('./instrumentation-node');
  startDemoDayTimer();
}
