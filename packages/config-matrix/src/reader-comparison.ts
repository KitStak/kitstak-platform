import { strict as assert } from 'node:assert';
import { ROLE_APPS } from '@kitstak/db/member-roles';
import { RELEASE_SET, type MatrixApp } from './configurations';
import { countResults, type MatrixCounts, type MatrixResult } from './results';

// Keep the reviewed surfaces independent from the two runs. A missing probe in
// the suite would otherwise remove it from both reports without a mismatch.
// `matrix-surfaces.test.ts` holds this list against each app's matrix suite in PR CI, so a new
// surface is added here in the same change (fix list F-141).
export const SURFACES_BY_APP: Record<MatrixApp, readonly string[]> = {
  crew: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'switcher',
    'cap:crew.sites.from_wms',
    'cap:crew.sites.from_wms#write',
    'cap:crew.jobs.from_pulse',
    'cap:crew.jobs.from_pulse#write',
    'cap:crew.builds.from_projects',
    'cap:crew.builds.from_projects#write',
    'cap:crew.crm.won_deals',
    'cap:crew.crm.won_deals#write',
    'cap:crew.ledger.agency_check',
  ],
  crm: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'switcher',
    'cap:crm.projects.programs',
    'cap:crm.ledger.balances',
  ],
  ledger: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'switcher',
    'cap:ledger.crm.accounts',
    'cap:ledger.crm.accounts#write',
    'cap:ledger.wms.bills',
    'cap:ledger.wms.bills#write',
    'cap:ledger.wms.purchase_orders',
    'cap:ledger.wms.purchase_orders#write',
    'cap:ledger.pulse.billing',
    'cap:ledger.pulse.billing#write',
    'cap:ledger.pulse.repeating_costs',
    'cap:ledger.pulse.close#write',
    'cap:ledger.projects.tasks',
    'cap:ledger.projects.tasks#write',
    'cap:ledger.projects.programs#write',
    'cap:ledger.crew.agency_hours',
    'cap:ledger.crew.agency_hours#write',
    'fallback:FB-06 own report',
  ],
  portal: [
    'launcher',
    'search',
    'search.disable-and-restore',
    'search.billing-only',
    'search.records',
    'search.warehouse-without-profile',
    'launcher.warehouse-without-profile',
    'search.suspended',
    'masters.linked',
  ],
  projects: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'switcher',
    'cap:projects.crm.deals',
    'cap:projects.crm.deals#write',
    'cap:projects.inventory.availability',
    'cap:projects.inventory.availability#write',
    'cap:projects.pulse.profit',
    'cap:projects.crew.time_off',
    'fallback:FB-01 manual materials',
    'fallback:FB-02 manual hours',
    'fallback:FB-06 own report',
  ],
  pulse: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'switcher',
    'cap:pulse.crm.deals',
    'cap:pulse.crm.deals#write',
    'cap:pulse.wms.jobs',
    'cap:pulse.wms.jobs#write',
    'cap:pulse.projects.time',
    'cap:pulse.projects.time#write',
    'cap:pulse.programs',
    'cap:pulse.programs#write',
    'cap:pulse.labor.from_crew',
    'cap:pulse.ledger.feed',
    'cap:pulse.ledger.feed#write',
  ],
  wms: [
    'gate',
    'page',
    'api.read',
    'api.write',
    'permission:settings.warehouse.create',
    'cap:wms.billing.to_ledger',
    'cap:wms.billing.to_ledger#write',
  ],
};

interface Report {
  app: MatrixApp;
  layer: string;
  revision: string;
  coreReaders: readonly string[];
  counts: MatrixCounts;
  results: MatrixResult[];
}

// A green Vitest exit alone cannot tell a missing report from a matching application.
// Compare the actual surfaces in both processes, excluding timestamps and runtime.
export function compareReaders(app: MatrixApp, revision: string, legacy: Report, core: Report) {
  assert.ok(revision, 'Expected the tested revision');
  assert.deepEqual(legacy.coreReaders, [], 'Expected legacy readers');
  assert.deepEqual(core.coreReaders, ROLE_APPS, 'Expected every Core reader');
  for (const report of [legacy, core]) {
    assert.equal(report.app, app);
    assert.equal(report.layer, 'server');
    assert.equal(report.revision, revision);
    assert.deepEqual(report.counts, countResults(report.results));
    assert.equal(report.counts.configurations, RELEASE_SET.length);
    assert.ok(report.counts.pass > 0);
    assert.equal(report.counts.fail, 0);
    const surfaces = new Set(SURFACES_BY_APP[app]);
    for (const plan of RELEASE_SET) {
      const rows = report.results.filter((r) => r.configuration === plan.id);
      assert.equal(rows.length, surfaces.size, app + ' ' + plan.id);
      assert.deepEqual(new Set(rows.map((r) => r.surface)), surfaces);
      for (const row of rows) {
        assert.equal(row.app, app);
        assert.ok(['pass', 'known_failure', 'not_applicable'].includes(row.status));
        if (row.status === 'pass') assert.equal(row.actual, row.expected);
        if (row.status === 'not_applicable') assert.equal(row.expected, 'n/a');
        assert.equal(row.kind, plan.kind);
        assert.deepEqual(row.states, plan.states);
      }
    }
  }
  const indexed = (report: Report) =>
    new Map(report.results.map((row) => [row.configuration + '/' + row.surface, row]));
  assert.deepEqual(indexed(core), indexed(legacy), app + ' matrix differs between role readers');
  return core.counts;
}
