/**
 * The program sweep and the settle after a summary write builds, charges, reminders and program
 * events, so they run only while Projects is at full access (LC-2), whoever started them: the cron,
 * a page load or a GET. View only, locked and an access read that fails are all skipped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';

const state = vi.hoisted(() => ({
  access: {} as Record<string, Access>,
  generated: [] as string[],
  transactions: 0,
}));

vi.mock('@/server/db', () => {
  const chain: Record<string, unknown> = {};
  for (const name of ['select', 'from', 'where', 'innerJoin', 'leftJoin', 'orderBy', 'limit'])
    chain[name] = () => chain;
  chain.then = (resolve: (rows: unknown[]) => void) => resolve([]);
  return {
    db: {
      ...chain,
      execute: async () => ({ rows: [] }),
      transaction: async () => {
        state.transactions += 1;
      },
    },
  };
});
vi.mock('@/server/entitlements', () => ({
  orgProjectsAccess: vi.fn(async (orgId: string) => {
    const access = state.access[orgId] ?? 'full';
    if (access === 'error') throw new Error('entitlements down');
    return access;
  }),
}));
vi.mock('./schedules', () => ({
  runScheduleGeneration: vi.fn(async (ctx: { orgId: string }) => {
    state.generated.push(ctx.orgId);
    return { builds: 1 };
  }),
}));

const { runProgramSweep, settleProgram } = await import('./sweep');

const ctx = (orgId: string) => ({
  orgId,
  orgSlug: orgId,
  userId: 'owner',
  userName: 'KitStak',
  orgRole: 'owner' as const,
  actorKind: 'integration' as const,
});

describe('program sweep and the access level (LC-2)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    // The test config turns allow-all on for every app (F-108); the job rule honors it (F-122).
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.access = { full: 'full', view: 'read_only', locked: 'locked', broken: 'error' };
    state.generated = [];
    state.transactions = 0;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('runs for a full org', async () => {
    expect(await runProgramSweep(ctx('full'))).toEqual({ generated: 1, settled: 0 });
    expect(state.generated).toEqual(['full']);
  });

  it('skips a view only org, a locked org and an org whose access cannot be read, and runs the next one', async () => {
    for (const org of ['view', 'locked', 'broken'])
      expect(await runProgramSweep(ctx(org))).toEqual({ generated: 0, settled: 0, skipped: true });
    expect(state.generated).toEqual([]);
    await runProgramSweep(ctx('full'));
    expect(state.generated).toEqual(['full']);
  });

  it('settles a program only for a full org', async () => {
    for (const org of ['view', 'locked', 'broken']) await settleProgram(ctx(org), 'program');
    expect(state.transactions).toBe(0);
    await settleProgram(ctx('full'), 'program');
    expect(state.transactions).toBe(1);
  });
});
