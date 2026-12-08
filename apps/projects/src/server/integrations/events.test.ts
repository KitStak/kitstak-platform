import { describe, expect, it } from 'vitest';
import { isDealWonWake } from './events';

describe('isDealWonWake', () => {
  it('knows the CRM deal won wake event', () => {
    expect(isDealWonWake({ kind: 'record_status_changed', payload: { wake: 'crm_deal_won' } })).toBe(true);
  });

  it('leaves ordinary link status changes and created tasks alone', () => {
    expect(isDealWonWake({ kind: 'record_status_changed', payload: {} })).toBe(false);
    expect(isDealWonWake({ kind: 'task_created', payload: { wake: 'crm_deal_won' } })).toBe(false);
  });
});
