/**
 * F-29: the same client and name were typed again in Projects after the CRM deal. Picking a CRM
 * deal or account on a new project now fills in the name and the client the account is linked to,
 * without replacing anything the person chose.
 */
import { describe, expect, it } from 'vitest';
import { crmPrefillPatch } from './crm-prefill';

const PREFILL = {
  name: 'Glow Co. LLC',
  customer: { id: '00000000-0000-4000-8000-000000000001', title: 'Glow Co. LLC' },
};

describe('crmPrefillPatch (F-29)', () => {
  it('fills the name and the linked client when neither is set', () => {
    expect(crmPrefillPatch({ nameInput: null, customer: null }, PREFILL)).toEqual({
      name: 'Glow Co. LLC',
      customer: {
        type: 'core_customer',
        id: PREFILL.customer.id,
        title: 'Glow Co. LLC',
        status: null,
        url: null,
      },
    });
  });

  it('never replaces a typed name or a picked client', () => {
    const picked = { type: 'core_customer' as const, id: 'other', title: 'Other', status: null, url: null };
    expect(crmPrefillPatch({ nameInput: 'Spring launch', customer: picked }, PREFILL)).toEqual({});
  });

  it('fills only the name when the account has no linked client', () => {
    expect(crmPrefillPatch({ nameInput: null, customer: null }, { name: 'Acme', customer: null })).toEqual({
      name: 'Acme',
    });
  });

  it('does nothing when CRM had nothing to give', () => {
    expect(crmPrefillPatch({ nameInput: null, customer: null }, null)).toEqual({});
  });
});
