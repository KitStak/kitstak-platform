import { describe, expect, it } from 'vitest';
import { OPEN_PLAN_STATUSES } from '@kitstak/entitlements';
import { isLiveSubscriptionStatus, type PlanSubscriptionStatus } from './plan-state';
import { retentionNote } from './retention-words';

const END = new Date('2027-03-01T10:00:00.000Z');

describe('retentionNote', () => {
  it('inside the recovery period names the day the data is kept until', () => {
    expect(retentionNote('crm', { endsAt: END, eligible: false }, 'UTC')).toBe(
      'Your data is kept until at least Mar 1, 2027. Add CRM again to pick up where you left off.',
    );
  });

  it('uses the reader time zone for the day', () => {
    expect(
      retentionNote(
        'crm',
        { endsAt: new Date('2027-03-01T02:00:00.000Z'), eligible: false },
        'America/Chicago',
      ),
    ).toContain('Feb 28, 2027');
  });

  it('past the end says nothing was deleted', () => {
    expect(retentionNote('ledger', { endsAt: END, eligible: true }, 'UTC')).toBe(
      'The recovery period ended on Mar 1, 2027. Nothing has been deleted. Add Ledger again to pick up where you left off.',
    );
  });

  it('with no end (a hold) promises no date and does not name the hold', () => {
    const note = retentionNote('wms', { endsAt: null, eligible: false }, 'UTC');
    expect(note).toBe('Your data is kept. Add WMS again to pick up where you left off.');
    expect(note).not.toMatch(/hold/i);
  });
});

describe('the retention clock and the plan phase agree on an open plan', () => {
  it('OPEN_PLAN_STATUSES equals the live subscription statuses', () => {
    const all: PlanSubscriptionStatus[] = [
      'incomplete',
      'trialing',
      'active',
      'past_due',
      'unpaid',
      'canceled',
    ];
    expect(all.filter(isLiveSubscriptionStatus)).toEqual([...OPEN_PLAN_STATUSES]);
  });
});
