// FB-09 (docs/architecture/TARGET.md): no standalone fallback rebuilds another app's engine.
// An app that works without a partner keeps a plain fallback (a user list, a manual entry, an
// export), never a copy of the partner's records. This reads every app's schema and fails when
// one app defines a table that is the core of another app's engine.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));

/**
 * The tables that make each app's engine. Exact names. Pulse keeps its own `time_punches` and
 * `paid_hours`: the owner decided its timekeeping is the standalone fallback when Crew is off
 * (OR-92 in docs/architecture/OWNER_REVIEW.md), and it has no shifts, schedules or pay records.
 */
const ENGINES = {
  crew: [
    'shifts',
    'shift_assignments',
    'shift_templates',
    'shift_requests',
    'schedule_weeks',
    'published_shifts',
    'published_assignments',
    'punches',
    'time_off_requests',
    'time_off_types',
    'person_pay',
    'person_wages',
    'payroll_exports',
  ],
  wms: [
    'inventory',
    'inventory_transactions',
    'inventory_allocations',
    'receipts',
    'shipments',
    'purchase_orders',
    'license_plates',
    'waves',
  ],
  ledger: [
    'invoices',
    'invoice_lines',
    'payments',
    'journal_entries',
    'journal_lines',
    'bills',
    'bank_accounts',
    'reconciliations',
  ],
  crm: ['boards', 'board_members', 'commercial_quotes', 'workspaces'],
  projects: ['milestones', 'task_dependencies', 'cycles', 'goals', 'sections'],
  pulse: ['job_plans', 'job_stats', 'fact_days', 'cost_entries', 'revenue_entries', 'standards'],
};

function files(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(path);
  }
  return out;
}
function tablesOf(source) {
  return [...source.matchAll(/\.table\(\s*['"]([a-z0-9_]+)['"]/g)].map((match) => match[1]);
}
function appTables(app) {
  return new Set(
    files(join(root, 'apps', app, 'src/server/db/schema')).flatMap((path) =>
      tablesOf(readFileSync(path, 'utf8')),
    ),
  );
}
function rebuilt(tables, app) {
  return Object.entries(ENGINES)
    .filter(([owner]) => owner !== app)
    .flatMap(([owner, names]) =>
      names.filter((name) => tables.has(name)).map((name) => `${app} defines ${name}, the ${owner} engine`),
    );
}

test('FB-09: no app defines the tables of another app engine', () => {
  const errors = [];
  for (const [app, engine] of Object.entries(ENGINES)) {
    const tables = appTables(app);
    assert.ok(tables.size > 20, `${app} schema is read`);
    // The owner really has its engine, so the names above are current.
    assert.deepEqual(
      engine.filter((name) => !tables.has(name)),
      [],
      `${app} engine tables`,
    );
    errors.push(...rebuilt(tables, app));
  }
  assert.deepEqual(errors, []);
  // Portal and the marketing site keep no tables at all.
  for (const app of ['portal', 'web']) assert.equal(appTables(app).size, 0, `${app} has no schema`);

  // A made-up rebuild is caught: a WMS with Crew's shifts, a Projects with stock.
  assert.deepEqual(rebuilt(new Set(['users', 'shifts']), 'wms'), ['wms defines shifts, the crew engine']);
  assert.deepEqual(rebuilt(new Set(['tasks', 'inventory']), 'projects'), [
    'projects defines inventory, the wms engine',
  ]);
  assert.deepEqual(rebuilt(new Set(tablesOf("x.table(\n  'invoices',")), 'crm'), [
    'crm defines invoices, the ledger engine',
  ]);
});
