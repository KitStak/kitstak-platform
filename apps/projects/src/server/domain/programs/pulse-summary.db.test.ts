import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';

const { level, links, jobs, report } = vi.hoisted(() => ({
  level: vi.fn(),
  links: vi.fn(),
  jobs: vi.fn(),
  report: vi.fn(),
}));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgSiblingLevel: level,
}));
vi.mock('@kitstak/db/record-links', async (original) => ({
  ...(await original<typeof import('@kitstak/db/record-links')>()),
  listRecordLinks: links,
}));
vi.mock('@kitstak/pulse-bridge/programs', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge/programs')>()),
  getJobsSummary: jobs,
  getProgramPulse: report,
}));

const job = { id: 'job', number: 'J-1', name: 'Packing', path: '/jobs/J-1' };
const result = {
  available: true,
  job,
  stamped: { totalCents: '1000001' },
  pendingSync: false,
  pendingSince: '2026-11-24T14:00:00Z',
  lastSyncAt: '2026-11-24T13:00:00Z',
};

describe.skipIf(!(await databaseReady(['pm.build_output'])))(
  'program overview and related Pulse jobs',
  () => {
    let org: TestOrg, owner: DomainContext, programs: typeof import('./index');
    const summary = () => programs.getProgramSummary(owner, 'MINT', { month: '2026-11' });
    beforeAll(async () => {
      links.mockResolvedValue([]);
      level.mockResolvedValue('off');
      programs = await import('./index');
      const { createFixtureProgram } = await import('./fixture');
      org = await createTestOrg('pulse-report');
      owner = await org.member('owner');
      programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
      await createFixtureProgram(owner, { key: 'MINT', startDate: '2026-11-25' });
    });
    afterAll(async () => {
      programs?.resetProgramClock();
      await org?.destroy();
    });
    beforeEach(() => {
      level.mockReset().mockResolvedValue('full');
      links.mockReset().mockResolvedValue([{ to: { type: 'pulse_job', id: 'other' } }]);
      jobs.mockReset().mockResolvedValue({
        available: true,
        moneyHidden: false,
        jobs: [{ ...job, id: 'other', revenueCents: '700' }],
      });
      report.mockReset().mockResolvedValue({ ...result, moneyHidden: false });
    });
    it('keeps Projects totals and skips all Pulse lookups when off', async () => {
      level.mockResolvedValue('off');
      const { allLinkedWork } = await import('./links');
      const work = await allLinkedWork(owner, 'MINT', '2026-11');
      expect(work).toMatchObject({
        pulseAvailable: false,
        relatedJobs: [],
        relatedCents: null,
        totalCents: work.programCents,
      });
      expect(work.programCents).not.toBeNull();
      expect(links).not.toHaveBeenCalled();
      expect(jobs).not.toHaveBeenCalled();
    });
    it.each(['full', 'read_only'])(
      'retains job identity without a financial verdict or totals at %s',
      async (access) => {
        level.mockResolvedValue(access);
        report.mockResolvedValue({ ...result, moneyHidden: true });
        jobs.mockResolvedValue({
          available: true,
          moneyHidden: true,
          jobs: [{ ...job, id: 'other', revenueCents: '700' }],
        });
        const view = await summary();
        expect(view.pulse).toEqual({
          available: true,
          moneyHidden: true,
          job: { id: 'job', number: 'J-1', name: 'Packing', url: expect.stringMatching(/\/jobs\/J-1$/) },
          state: 'hidden',
          text: '',
          projectsCents: null,
          pulseCents: null,
          deltaCents: null,
          pendingSince: null,
          lastSyncAt: null,
        });
        expect(view.alerts.some((alert) => alert.kind === 'pulse_out_of_sync')).toBe(false);
        expect(view.linkedWork).toMatchObject({
          pulseAvailable: true,
          relatedJobs: [{ id: 'other', revenueCents: null }],
          relatedCents: null,
          totalCents: view.linkedWork?.programCents,
        });
      },
    );
    it('keeps permitted comparisons and related revenue readable on view only plans', async () => {
      level.mockResolvedValue('read_only');
      const view = await summary();
      expect(view.pulse).toMatchObject({ state: 'off', pulseCents: '1000001', job: { number: 'J-1' } });
      expect(view.linkedWork).toMatchObject({
        relatedJobs: [{ revenueCents: '700' }],
        relatedCents: '700',
        totalCents: String(Number(view.linkedWork?.programCents) + 700),
      });
    });
    it('only offers to link a new job at full access', async () => {
      report.mockResolvedValue({ ...result, job: null, moneyHidden: false });
      level.mockResolvedValue('read_only');
      expect((await summary()).pulse).toBeNull();
      level.mockResolvedValue('full');
      expect((await summary()).pulse?.state).toBe('no_job');
      report.mockResolvedValue({ ...result, job: null, moneyHidden: true });
      expect((await summary()).pulse).toBeNull();
    });
  },
);
