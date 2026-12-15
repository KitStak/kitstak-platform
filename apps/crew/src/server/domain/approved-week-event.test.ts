import { expect, it, vi } from 'vitest';
import { publishWorkflow } from '@kitstak/events';
vi.mock('@kitstak/events', () => ({ publishWorkflow: vi.fn() }));
import { approvedBuckets, publishApprovedWeek } from './approved-week-event';
import type { Transaction } from '@/server/db';
import type { DomainContext } from './_shared';

it('keeps exact daily totals for worked and unassigned segments across all three buckets', () => {
  const day = { regularMinutes: 481, otMinutes: 17, dtMinutes: 1 };
  const entries = approvedBuckets(day, [
    { key: 'a', minutes: 50 },
    { key: 'b', minutes: 50 },
    { key: null, minutes: 50 },
  ]);
  expect(entries.map((r) => r.jobId)).toEqual(['a', 'b', null]);
  expect(entries.map((r) => r.regular)).toEqual([268, 267, 267]);
  expect(entries.map((r) => r.overtime)).toEqual([10, 9, 9]);
  expect(entries.map((r) => r.doubleTime)).toEqual([1, 1, 0]);
  expect(approvedBuckets(day, [])).toEqual([{ jobId: null, regular: 802, overtime: 28, doubleTime: 2 }]);
});

it('publishes a correcting empty snapshot when no worked shifts remain', async () => {
  const tx = { execute: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as Transaction;
  try {
    vi.stubEnv('KITSTAK_TIME_PREVIEW_ORG', 'chosen');
    vi.stubEnv('VERCEL_ENV', 'preview');
    await publishApprovedWeek(
      tx,
      { orgId: 'chosen', userId: 'supervisor', actorKind: 'user' } as DomainContext,
      'site',
      '2026-01-01',
      3,
      new Date(),
      [],
    );
    expect(publishWorkflow).toHaveBeenCalledWith(
      tx,
      'chosen',
      'crew',
      expect.objectContaining({
        entityVersion: 3,
        entityId: 'site:2026-01-01',
        payload: { siteId: 'site', weekStart: '2026-01-01', entries: [] },
      }),
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it('does not read time or publish outside the designated Preview user approval', async () => {
  const execute = vi.fn();
  const tx = { execute } as unknown as Transaction;
  const approve = (orgId: string, actorKind: string) =>
    publishApprovedWeek(tx, { orgId, actorKind } as DomainContext, 'site', '2026-01-01', 1, new Date(), []);
  try {
    vi.stubEnv('KITSTAK_TIME_PREVIEW_ORG', 'chosen');
    vi.stubEnv('VERCEL_ENV', 'production');
    await approve('chosen', 'user');
    vi.stubEnv('VERCEL_ENV', 'preview');
    await approve('other', 'user');
    await approve('chosen', 'system');
    await approve('chosen', 'device');
    expect(execute).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});
