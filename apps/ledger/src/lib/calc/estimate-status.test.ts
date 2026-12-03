import { describe, expect, it } from 'vitest';
import { customerCanDecide, estimateShownStatus } from './estimate-status';

describe('estimate status', () => {
  it('shows a sent estimate past its good until date as expired', () => {
    expect(estimateShownStatus('sent', '2026-11-30', '2026-12-01')).toBe('expired');
    expect(estimateShownStatus('sent', '2026-12-01', '2026-12-01')).toBe('sent');
    expect(estimateShownStatus('sent', null, '2030-01-01')).toBe('sent');
  });

  it('never marks a decided or invoiced estimate as expired', () => {
    expect(estimateShownStatus('accepted', '2020-01-01', '2026-12-01')).toBe('accepted');
    expect(estimateShownStatus('invoiced', '2020-01-01', '2026-12-01')).toBe('invoiced');
    expect(estimateShownStatus('draft', '2020-01-01', '2026-12-01')).toBe('draft');
  });

  it('lets the customer decide only while it is sent and not expired', () => {
    expect(customerCanDecide('sent', '2026-12-05', '2026-12-01')).toBe(true);
    expect(customerCanDecide('sent', '2026-11-05', '2026-12-01')).toBe(false);
    expect(customerCanDecide('accepted', null, '2026-12-01')).toBe(false);
  });
});
