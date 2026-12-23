import { describe, expect, it } from 'vitest';
import { PRODUCT_IDS, type ProductId } from '@kitstak/billing/catalog';
import type { ModulePlan, PlanState } from '@kitstak/billing/plan-state';
import { EXPORT_EVERYTHING_PATH, exportEverythingHref, offersExport } from './data-export';

function modules(over: Partial<Record<ProductId, Partial<ModulePlan>>>): PlanState['modules'] {
  return Object.fromEntries(
    PRODUCT_IDS.map((product) => [
      product,
      { product, access: 'locked', inPlan: false, source: null, quantity: null, ...over[product] },
    ]),
  ) as PlanState['modules'];
}

describe('exportEverythingHref', () => {
  it('has a path for every app, under the address of the app', () => {
    for (const id of PRODUCT_IDS) {
      if (id !== 'crm') expect(EXPORT_EVERYTHING_PATH[id]).toMatch(/^\/api\/.+\/everything\.zip$/);
      expect(exportEverythingHref(`https://${id}.kitstak.test`, id, 'acme')).toMatch(
        new RegExp(`^https://${id}\\.kitstak\\.test/`),
      );
    }
    expect(exportEverythingHref('https://wms.kitstak.test', 'wms', 'acme')).toBe(
      'https://wms.kitstak.test/api/exports/everything.zip',
    );
    expect(exportEverythingHref('https://crew.kitstak.test/', 'crew', 'acme')).toBe(
      'https://crew.kitstak.test/api/v1/export/everything.zip',
    );
  });

  it('opens the CRM page with the export button, under the organization, not the API', () => {
    // The CRM API reads the organization from a header a link cannot send (400 without it).
    expect(exportEverythingHref('https://crm.kitstak.test/', 'crm', 'acme')).toBe(
      'https://crm.kitstak.test/acme/admin/usage',
    );
    expect(exportEverythingHref('https://crm.kitstak.test', 'crm', 'a b/c')).toBe(
      'https://crm.kitstak.test/a%20b%2Fc/admin/usage',
    );
  });
});

describe('offersExport', () => {
  const paid = { access: 'full', inPlan: true, source: 'paid' } as const;

  it('is not shown for an app on a plan in good standing', () => {
    expect(offersExport({ phase: 'active', modules: modules({ crm: paid }) }, 'crm', null)).toBe(false);
  });

  it('is shown for every app of a plan that is set to end, pausing, paused, unpaid or over', () => {
    for (const phase of ['cancel_scheduled', 'pause_scheduled'] as const)
      expect(offersExport({ phase, modules: modules({ crm: paid }) }, 'crm', null)).toBe(true);
    const viewOnly = { access: 'read_only', inPlan: true, source: 'paid' } as const;
    for (const phase of ['paused', 'unpaid', 'ended', 'trial_ended'] as const)
      expect(offersExport({ phase, modules: modules({ crm: viewOnly }) }, 'crm', null)).toBe(true);
  });

  it('is not shown for an app the organization never had', () => {
    expect(offersExport({ phase: 'cancel_scheduled', modules: modules({ crm: paid }) }, 'wms', null)).toBe(
      false,
    );
  });

  it('is shown for an app in its recovery period, also when the rest of the plan is fine', () => {
    const state = { phase: 'active', modules: modules({ wms: paid, crm: { access: 'read_only' } }) } as const;
    expect(offersExport(state, 'crm', 'read_only')).toBe(true);
    expect(offersExport(state, 'wms', null)).toBe(false);
  });

  it('is not shown for a locked app: the app refuses every read', () => {
    const state = { phase: 'ended', modules: modules({ crm: { access: 'locked', inPlan: true } }) } as const;
    expect(offersExport(state, 'crm', 'locked')).toBe(false);
    expect(offersExport(state, 'crm', null)).toBe(false);
  });
});
