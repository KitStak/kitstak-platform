import { beforeEach, expect, it, vi } from 'vitest';
import { programPulseReport, visibleParity } from './pulse-report';

const { read, level } = vi.hoisted(() => ({ read: vi.fn(), level: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/entitlements', () => ({ orgSiblingLevel: level }));
vi.mock('@kitstak/pulse-bridge/programs', () => ({ getProgramPulse: read }));

const ctx = { orgId: 'org', userId: 'reader' } as Parameters<typeof programPulseReport>[0];
const report = () => programPulseReport(ctx, 'program', '2026-11');

beforeEach(() => {
  read
    .mockReset()
    .mockResolvedValue({ available: true, job: { number: 'J-1' }, stamped: { totalCents: '500' } });
  level.mockReset();
});

it('skips the retained Pulse link when the sibling gate denies access', async () => {
  level.mockResolvedValue('off');
  expect(await report()).toEqual({ available: false, reason: 'not_licensed' });
  expect(level).toHaveBeenCalledWith('org', 'pulse', 'read', 'projects.pulse.profit');
  expect(read).not.toHaveBeenCalled();
});

it('checks each read again when a plan becomes view only, then locked', async () => {
  level.mockResolvedValueOnce('full').mockResolvedValueOnce('read_only').mockResolvedValueOnce('off');
  expect(await report()).toMatchObject({ available: true, readOnly: false });
  expect(await report()).toMatchObject({ available: true, readOnly: true, stamped: { totalCents: '500' } });
  expect(await report()).toMatchObject({ available: false });
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledWith({}, ctx, { programId: 'program', month: '2026-11' });
});

it('preserves a denial by the Pulse reader even for full plans', async () => {
  level.mockResolvedValue('full');
  read.mockResolvedValue({ available: false, reason: 'no_access' });
  expect(await report()).toEqual({ available: false, reason: 'no_access' });
});

it('leaves the native report usable without querying Pulse when the plan lookup fails', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    level.mockRejectedValue(new Error('private detail'));
    expect(await report()).toEqual({ available: false, reason: 'not_licensed' });
    expect(read).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith('[projects] Pulse financial report access unavailable');
  } finally {
    warning.mockRestore();
  }
});

const gap = {
  available: true,
  job: { id: 'job', number: 'J-1', name: 'Kit', url: '/jobs/J-1' },
  projectsCents: '100',
  pulseCents: '105',
  deltaCents: '5',
  state: 'off' as const,
  text: 'Pulse is $0.05 off',
  pendingSince: '2026-12-01T01:00:00Z',
  lastSyncAt: '2026-11-30T08:00:00Z',
};
it('keeps detailed reconciliation data exclusive to sync readers', () => {
  expect(visibleParity(gap, true)).toEqual(gap);
  expect(visibleParity(gap, false)).toEqual({
    ...gap,
    state: 'hidden',
    text: '',
    projectsCents: null,
    pulseCents: null,
    deltaCents: null,
    pendingSince: null,
    lastSyncAt: null,
  });
  expect(visibleParity({ ...gap, job: null, state: 'no_job', text: 'No job' }, false)).toMatchObject({
    state: 'no_job',
    pendingSince: null,
    lastSyncAt: null,
  });
});
it('shows matches and pending notices aged ten minutes without disclosing timestamps', () => {
  const wait = { ...gap, state: 'catching_up' as const, text: 'Pulse is catching up' };
  const start = Date.parse(gap.pendingSince);
  expect(visibleParity(wait, false, start + 599999)).toMatchObject({ state: 'hidden', text: '' });
  expect(visibleParity(wait, false, start + 600000)).toMatchObject({
    state: 'catching_up',
    text: wait.text,
    pendingSince: null,
    lastSyncAt: null,
  });
  expect(visibleParity({ ...gap, state: 'matches', text: 'Matches' }, false)).toMatchObject({
    state: 'matches',
    text: 'Matches',
    deltaCents: null,
  });
});
