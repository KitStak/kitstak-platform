/**
 * F-29: the same client and name were typed again in Projects after the CRM deal. Picking a CRM
 * deal or account on a new project now fills in the name and the client the account is linked to,
 * without replacing anything the person chose.
 */
import { describe, expect, it } from 'vitest';
import { crmPrefillPatch, wizardCrmRecord, verifyCrmChoice } from './crm-prefill';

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

describe('CRM link on new project', () => {
  const manual = { type: 'crm_account', id: 'account', title: 'Account', status: null, url: null } as const;
  it('drops the deep link and the manual choice after provider denial', () => {
    expect(wizardCrmRecord(false, undefined, 'deal', 'Old deal')).toBeNull();
    expect(wizardCrmRecord(false, manual, 'deal', 'Old deal')).toBeNull();
    expect(wizardCrmRecord(true, null, 'deal', 'Old deal')).toBeNull();
    expect(wizardCrmRecord(true, manual, 'deal', 'Old deal')).toBe(manual);
  });
  it.each([undefined, manual])(
    'checks the exact selected id even when absent from the first page',
    async (choice) => {
      const current = wizardCrmRecord(true, choice, 'deal');
      expect(current?.id).toBe(choice?.id ?? 'deal');
      expect(
        await verifyCrmChoice(current, async ({ itemId }) => ({
          ok: true,
          data: itemId === current?.id ? PREFILL : null,
        })),
      ).toBe(true);
      expect(await verifyCrmChoice(current, async () => ({ ok: true, data: null }))).toBe(false);
      expect(await verifyCrmChoice(current, async () => ({ ok: false }))).toBe(false);
      expect(
        await verifyCrmChoice(current, async () => {
          throw new Error('offline');
        }),
      ).toBe(false);
    },
  );
  it('creates standalone projects without any CRM request', async () => {
    expect(
      await verifyCrmChoice(null, async () => {
        throw new Error('unexpected');
      }),
    ).toBe(true);
  });
});
