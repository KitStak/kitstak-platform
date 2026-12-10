/**
 * `npx tsx scripts/quarantine-backfill.ts [--apply] [--schema=wms_<id>]` (F-04 one-time data fix).
 *
 * Return station receives with the Quarantine disposition made before the F-04 fix are still plain
 * sellable stock at the station. For `wms` and every registered tenant schema this lists, per
 * warehouse, each such bucket: RMA, SKU, lot, location, on hand, allocated, and how many units are
 * quarantined, holdable (unallocated) and allocated (manual review).
 *
 * Without --apply: lists only, writes nothing; exits 1 when anything is found.
 * With --apply: gives the unallocated quarantined units the damage reason "Quarantined" through
 * Inventory > Change attributes (ledger "Attributes Change", source "Quarantine data fix"), adding
 * the lookup value first where a warehouse lacks it. Allocated or shipped units are never touched;
 * allocated ones are listed for manual review. Safe to run more than once.
 *
 * --schema=<name> limits the run to one warehouse schema (as listed in core.wms_tenants, or wms).
 *
 * Production (from the repo root, after a dry run against a copy):
 *   node deploy/with-prod-db.mjs pnpm --filter kitstak-wms exec tsx scripts/quarantine-backfill.ts
 *   node deploy/with-prod-db.mjs pnpm --filter kitstak-wms exec tsx scripts/quarantine-backfill.ts --apply
 */
import type { AppDb } from '../src/server/api/db';
import { closeDb, configuredDatabaseKind, getDb, getTenantDb } from '../src/server/db';
import {
  findUnheldQuarantine,
  holdUnheldQuarantine,
  type QuarantineBackfillRow,
} from '../src/server/repositories/quarantine-backfill';
import { listTenantSchemas } from '../src/server/tenancy/migrations';

const apply = process.argv.includes('--apply');
const schemaArg = process.argv.find((a) => a.startsWith('--schema='))?.split('=')[1];

const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function describe(r: QuarantineBackfillRow): string {
  return [
    `RMA ${r.rmas}`,
    `SKU ${r.sku}`,
    `lot ${r.lotNumber ?? '-'}`,
    `location ${r.location}`,
    `on hand ${r.onHand}`,
    `allocated ${r.allocated}`,
    `quarantined ${r.quarantined}`,
    `to hold ${r.toHold}`,
    `review ${r.needsReview}`,
  ].join(' | ');
}

function list(rows: readonly QuarantineBackfillRow[]): void {
  let warehouse: string | null = null;
  for (const r of rows) {
    if (r.warehouse !== warehouse) {
      warehouse = r.warehouse;
      out(`  warehouse ${warehouse}`);
    }
    out(`    - ${describe(r)}`);
  }
}

async function runSchema(schema: string, db: AppDb): Promise<number> {
  out(`schema ${schema}`);
  if (!apply) {
    const rows = await findUnheldQuarantine(db);
    if (!rows.length) out('  nothing to fix');
    list(rows);
    return rows.length;
  }
  const res = await holdUnheldQuarantine(db);
  if (!res.found.length) out('  nothing to fix');
  list(res.found);
  if (res.reasonAdded) out('  added damage reason "Quarantined"');
  for (const h of res.held)
    out(`  held ${h.units} unit(s): ${h.row.warehouse} ${h.row.location} ${h.row.sku}`);
  for (const r of res.review)
    out(`  REVIEW ${r.needsReview} allocated unit(s): ${r.warehouse} ${r.location} ${r.sku} (RMA ${r.rmas})`);
  for (const f of res.failed) out(`  FAILED ${f.row.warehouse} ${f.row.location} ${f.row.sku}: ${f.message}`);
  return res.failed.length;
}

async function main(): Promise<number> {
  try {
    const platform = await getDb();
    out(`quarantine backfill (${apply ? 'apply' : 'dry run'}) - ${configuredDatabaseKind()}`);
    const schemas = (await listTenantSchemas(platform)).filter((s) => !schemaArg || s === schemaArg);
    if (schemaArg && !schemas.length) throw new Error(`No warehouse schema named ${schemaArg}`);
    let total = 0;
    for (const schema of schemas)
      total += await runSchema(schema, schema === 'wms' ? platform : await getTenantDb(schema));
    if (!apply && total) out(`${total} bucket(s) to fix. Run again with --apply to hold them.`);
    return total === 0 ? 0 : 1;
  } finally {
    await closeDb();
  }
}

void main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(
      `quarantine backfill failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  },
);
