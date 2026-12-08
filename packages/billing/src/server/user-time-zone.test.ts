/**
 * F-46 (KS-04): the plan banner in the product apps wrote trial dates in UTC, while the Portal
 * billing pages and Stripe used the person's own zone. `getAppPlanView` now reads the zone saved on
 * the account when the app does not pass one. No database needed: the reads are stubbed.
 */
import { describe, expect, it } from 'vitest';
import { formatDayShort } from '../catalog';
import type { BillingReadDb } from './db';
import { userTimeZone, validTimeZone } from './state';

/** A db whose one select resolves to `rows` (or rejects with `error`). */
function stubDb(rows: readonly Record<string, unknown>[], error?: Error): BillingReadDb {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: () => (error ? Promise.reject(error) : Promise.resolve(rows)),
  };
  return { select: () => chain } as unknown as BillingReadDb;
}

describe('validTimeZone', () => {
  it('keeps a real IANA zone', () => {
    expect(validTimeZone('America/Chicago')).toBe('America/Chicago');
  });

  it.each([null, undefined, '', '   ', 'Not/AZone', 42])('drops %o', (value) => {
    expect(validTimeZone(value)).toBeNull();
  });
});

describe('userTimeZone', () => {
  it('returns the zone saved on the account', async () => {
    expect(await userTimeZone(stubDb([{ timeZone: 'America/Chicago' }]), 'u1')).toBe('America/Chicago');
  });

  it('returns null with no row, no zone, or a broken zone', async () => {
    expect(await userTimeZone(stubDb([]), 'u1')).toBeNull();
    expect(await userTimeZone(stubDb([{ timeZone: null }]), 'u1')).toBeNull();
    expect(await userTimeZone(stubDb([{ timeZone: 'Mars/Base' }]), 'u1')).toBeNull();
  });

  it('never throws: a failed read means "no zone"', async () => {
    expect(await userTimeZone(stubDb([], new Error('boom')), 'u1')).toBeNull();
  });

  it('is what makes the banner agree with billing: Dec 8 in Chicago, not Dec 9 in UTC', () => {
    // A 10 day trial started on Nov 28 at 7 pm in Chicago ends on Dec 9 at 01:00 UTC.
    const endsAt = new Date('2026-12-09T01:00:00Z');
    expect(formatDayShort(endsAt)).toBe('Dec 9');
    expect(formatDayShort(endsAt, 'America/Chicago')).toBe('Dec 8');
  });
});
