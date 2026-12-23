/**
 * The retention rule (ADR-022): the terms that apply, when the clock starts, when it ends, and that
 * the end only marks data as eligible. Pure: no database. The database half is retention.db.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECOVERY_DAYS,
  accessEndedAt,
  appRetention,
  resolveRetentionTerms,
  type RetentionClockInput,
  type RetentionPolicyInput,
} from './retention';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const DAY = 24 * 60 * 60 * 1000;
const REMOVED = new Date('2026-12-01T10:00:00.000Z');

function policy(patch: Partial<RetentionPolicyInput>): RetentionPolicyInput {
  return { orgId: null, module: null, recoveryDays: 90, basis: 'default', legalHold: false, ...patch };
}

function row(patch: Partial<RetentionClockInput>): RetentionClockInput {
  return {
    status: 'canceled',
    source: 'stripe',
    periodEnd: REMOVED,
    revokedAt: null,
    updatedAt: new Date('2026-12-01T10:00:01.000Z'),
    planOpen: false,
    ...patch,
  };
}

describe('resolveRetentionTerms', () => {
  it('is 90 days with no rows at all', () => {
    expect(DEFAULT_RECOVERY_DAYS).toBe(90);
    expect(resolveRetentionTerms([], ORG, 'crm')).toEqual({
      recoveryDays: 90,
      basis: 'default',
      legalHold: false,
    });
  });

  it('takes the platform default from its row, the row for the app before the row for every app', () => {
    const rows = [policy({ recoveryDays: 120 }), policy({ module: 'ledger', recoveryDays: 400 })];
    expect(resolveRetentionTerms(rows, ORG, 'crm').recoveryDays).toBe(120);
    expect(resolveRetentionTerms(rows, ORG, 'ledger').recoveryDays).toBe(400);
  });

  it('a contract extends the period for that organization only', () => {
    const rows = [policy({}), policy({ orgId: ORG, recoveryDays: 365, basis: 'contract' })];
    expect(resolveRetentionTerms(rows, ORG, 'wms')).toEqual({
      recoveryDays: 365,
      basis: 'contract',
      legalHold: false,
    });
    expect(resolveRetentionTerms(rows, OTHER, 'wms').recoveryDays).toBe(90);
  });

  it('a row for one app does not reach the other apps', () => {
    const rows = [
      policy({}),
      policy({ orgId: ORG, module: 'ledger', recoveryDays: 2555, basis: 'regulation' }),
    ];
    expect(resolveRetentionTerms(rows, ORG, 'ledger')).toMatchObject({
      recoveryDays: 2555,
      basis: 'regulation',
    });
    expect(resolveRetentionTerms(rows, ORG, 'crm')).toMatchObject({ recoveryDays: 90, basis: 'default' });
  });

  it('never shortens: a row below the default changes nothing, and the longest row wins', () => {
    const rows = [
      policy({}),
      policy({ orgId: ORG, recoveryDays: 30, basis: 'contract' }),
      policy({ orgId: ORG, module: 'crm', recoveryDays: 180, basis: 'contract' }),
    ];
    expect(resolveRetentionTerms(rows, ORG, 'wms')).toMatchObject({ recoveryDays: 90, basis: 'default' });
    expect(resolveRetentionTerms(rows, ORG, 'crm')).toMatchObject({ recoveryDays: 180, basis: 'contract' });
  });

  it('a legal hold on any applying row holds', () => {
    const rows = [
      policy({}),
      policy({ orgId: ORG, recoveryDays: 365, basis: 'contract' }),
      policy({ orgId: ORG, module: 'ledger', recoveryDays: 90, basis: 'legal_hold', legalHold: true }),
    ];
    expect(resolveRetentionTerms(rows, ORG, 'ledger')).toEqual({
      recoveryDays: 365,
      basis: 'legal_hold',
      legalHold: true,
    });
    expect(resolveRetentionTerms(rows, ORG, 'crm').legalHold).toBe(false);
  });
});

describe('accessEndedAt', () => {
  const now = new Date('2026-12-20T00:00:00.000Z');

  it('is null while the app is open in full', () => {
    expect(accessEndedAt(row({ status: 'active', periodEnd: null }), now)).toBeNull();
    expect(
      accessEndedAt(
        row({ status: 'trialing', source: 'trial', periodEnd: new Date(now.getTime() + DAY) }),
        now,
      ),
    ).toBeNull();
    // Canceled with paid time left: still full.
    expect(accessEndedAt(row({ periodEnd: new Date(now.getTime() + DAY) }), now)).toBeNull();
  });

  it('a removed app and an ended plan start at the period end the sync wrote', () => {
    expect(accessEndedAt(row({}), now)).toEqual(REMOVED);
  });

  it('a trial starts at its end', () => {
    const end = new Date('2026-12-17T15:04:05.000Z');
    expect(accessEndedAt(row({ status: 'trialing', source: 'trial', periodEnd: end }), now)).toEqual(end);
  });

  it('a staff revoke starts at the revoke, an ended manual grant at its last write', () => {
    const revokedAt = new Date('2026-12-05T08:00:00.000Z');
    const updatedAt = new Date('2026-12-06T08:00:00.000Z');
    expect(accessEndedAt(row({ source: 'manual', periodEnd: null, revokedAt, updatedAt }), now)).toEqual(
      revokedAt,
    );
    expect(accessEndedAt(row({ source: 'manual', periodEnd: null, updatedAt }), now)).toEqual(updatedAt);
  });

  it('a late payment with no open plan starts at the end of the grace days', () => {
    const since = new Date('2026-12-01T00:00:00.000Z');
    expect(accessEndedAt(row({ status: 'past_due', periodEnd: since }), now)).toEqual(
      new Date('2026-12-08T00:00:00.000Z'),
    );
  });

  it('does not run while an open plan still carries the app: unpaid and paused plans have not ended', () => {
    expect(accessEndedAt(row({ planOpen: true }), now)).toBeNull();
    expect(accessEndedAt(row({ status: 'past_due', periodEnd: REMOVED, planOpen: true }), now)).toBeNull();
  });

  it('a staff revoke starts the clock also while the plan still carries and bills the app', () => {
    const revokedAt = new Date('2026-12-05T08:00:00.000Z');
    expect(accessEndedAt(row({ source: 'manual', periodEnd: null, revokedAt, planOpen: true }), now)).toEqual(
      revokedAt,
    );
  });
});

describe('appRetention', () => {
  const terms = { recoveryDays: 90, basis: 'default', legalHold: false } as const;
  const end = new Date(REMOVED.getTime() + 90 * DAY);

  it('is null while the clock is not running', () => {
    expect(
      appRetention('crm', row({ status: 'active' }), terms, new Date('2027-06-01T00:00:00Z')),
    ).toBeNull();
  });

  it('inside the recovery period: view only, an end date, not eligible', () => {
    expect(appRetention('crm', row({}), terms, new Date(end.getTime() - 1))).toEqual({
      module: 'crm',
      access: 'read_only',
      endedAt: REMOVED,
      endsAt: end,
      recoveryDays: 90,
      basis: 'default',
      legalHold: false,
      eligible: false,
    });
  });

  it('from the end on: eligible, and still view only (expiry changes no access)', () => {
    for (const now of [end, new Date(end.getTime() + 400 * DAY)]) {
      expect(appRetention('crm', row({}), terms, now)).toMatchObject({
        access: 'read_only',
        endsAt: end,
        eligible: true,
      });
    }
  });

  it('a legal hold has no end and is never eligible', () => {
    const held = { recoveryDays: 90, basis: 'legal_hold', legalHold: true } as const;
    expect(appRetention('ledger', row({}), held, new Date('2036-01-01T00:00:00Z'))).toMatchObject({
      endsAt: null,
      eligible: false,
      legalHold: true,
    });
  });

  it('a revoked app is locked and its data has the same clock', () => {
    const revokedAt = new Date('2026-12-05T08:00:00.000Z');
    expect(
      appRetention(
        'wms',
        row({ source: 'manual', periodEnd: null, revokedAt }),
        terms,
        new Date('2026-12-06T00:00:00Z'),
      ),
    ).toMatchObject({ access: 'locked', endedAt: revokedAt, eligible: false });
  });
});
