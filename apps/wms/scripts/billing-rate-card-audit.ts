/**
 * `pnpm run billing:rate-card-audit [--json] [--schema=<wms schema>[,<schema>...]]`
 *
 * READ ONLY report of saved 3PL Billing rate cards, one WMS schema (tenant) at a time. It never
 * writes: each schema is read inside a READ ONLY transaction (src/server/repositories/billing-audit.ts).
 * It lists:
 *   1. fees whose saved tiers overlap or leave a gap under the inclusive tier rule (1 to 99,
 *      100 to 499, 500 and up), with the corrected tiers. Those fees still bill correctly, but
 *      the fee editor refuses them on the next save until the tiers are corrected;
 *   2. fee families whose Charge If thresholds leave a gap or double match (the warnings saving
 *      a fee shows);
 *   3. Product Weight / Total Weight conditions (saved in ounces) whose value looks like it was
 *      typed in pounds, for a person to review.
 *
 * Target: local PGlite (.data/pglite; stop `next dev` first) unless DATABASE_URL is set.
 * Production (from the repo root, read only):
 *   node deploy/with-prod-db.mjs pnpm --filter kitstak-wms run billing:rate-card-audit
 * Exit code: 0 nothing to review, 1 findings listed, 2 the report failed.
 */
import { sql } from 'drizzle-orm';
import { WMS_PLATFORM_SCHEMA } from '@kitstak/db/wms-tenants';
import type { AppDb } from '@/server/api/db';
import { closeDb, configuredDatabaseKind, getDb, getTenantDb } from '@/server/db';
import { dbAll } from '@/server/db/sql';
import { listTenantSchemas } from '@/server/tenancy/migrations';
import {
  auditRateCardsReadOnly,
  type AuditTier,
  type RateCardAudit,
} from '@/server/repositories/billing-audit';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    'Usage: billing:rate-card-audit [--json] [--schema=wms,wms_<org hex>]\n' +
      'Read-only report of rate card tiers, Charge If gaps and weight units, per WMS schema.\n',
  );
  process.exit(0);
}
const asJson = args.includes('--json');
const only = args
  .filter((a) => a.startsWith('--schema='))
  .flatMap((a) => a.slice('--schema='.length).split(','))
  .map((x) => x.trim())
  .filter(Boolean);

const out = (line = ''): void => {
  process.stdout.write(`${line}\n`);
};

/** Organization names per WMS schema, when the core registry exists (fresh local DBs may not have it). */
async function tenantNames(db: AppDb): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ok = await dbAll<{ ok: boolean }>(
    db,
    sql`SELECT to_regclass('core.wms_tenants') IS NOT NULL AND to_regclass('core.organization') IS NOT NULL AS ok`,
  );
  if (!ok[0]?.ok) return names;
  const rows = await dbAll<{ schema: string; name: string }>(
    db,
    sql`SELECT t.schema_name AS schema, o.name AS name FROM core.wms_tenants t JOIN core.organization o ON o.id = t.org_id`,
  );
  for (const r of rows) names.set(r.schema, r.name);
  if (!names.has(WMS_PLATFORM_SCHEMA)) {
    const platform = await dbAll<{ name: string }>(
      db,
      sql`SELECT name FROM core.organization WHERE slug = 'kitstak' LIMIT 1`,
    );
    if (platform[0]) names.set(WMS_PLATFORM_SCHEMA, platform[0].name);
  }
  return names;
}

const qty = (n: number): string => String(Math.round(n * 10_000) / 10_000);
const tiersText = (tiers: readonly AuditTier[]): string =>
  tiers.map((t) => `${qty(t.fromQty)}${t.toQty === null ? '+' : `-${qty(t.toQty)}`} @${t.rate}`).join('; ');

/** A plain-text table: one header row, a rule, then rows, columns padded to their widest cell. */
function table(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]) =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(headers), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)];
}

interface TenantAudit extends RateCardAudit {
  readonly schema: string;
  readonly tenant: string;
}

function printReport(audits: readonly TenantAudit[]): void {
  const tiers = audits.flatMap((a) => a.tiers.map((f) => ({ ...f, tenant: a.tenant })));
  const families = audits.flatMap((a) => a.families.map((f) => ({ ...f, tenant: a.tenant })));
  const weights = audits.flatMap((a) => a.weights.map((f) => ({ ...f, tenant: a.tenant })));

  out(`\n1. Tiers that overlap or leave a gap (${tiers.length})`);
  out('   They bill correctly today; the fee editor refuses them on the next save.');
  out('   Corrected tiers bill the same amounts as the saved ones do today.');
  if (tiers.length)
    for (const l of table(
      ['Tenant', 'Client', 'Rate card', 'Fee', 'Issue', 'Saved tiers', 'Corrected tiers'],
      tiers.map((f) => [
        f.tenant,
        f.client,
        f.contract,
        f.fee,
        f.kinds.join(', '),
        tiersText(f.tiers),
        f.correctedProblem ? `manual fix: ${f.correctedProblem}` : tiersText(f.corrected),
      ]),
    ))
      out(`   ${l}`);

  out(
    `\n2. Charge If thresholds with a gap or double match (${families.length} famil${families.length === 1 ? 'y' : 'ies'})`,
  );
  if (families.length)
    for (const l of table(
      ['Tenant', 'Client', 'Rate card', 'Fees', 'Warning'],
      families.flatMap((f) => f.warnings.map((w) => [f.tenant, f.client, f.contract, f.fees.join(' / '), w])),
    ))
      out(`   ${l}`);

  out(`\n3. Weight conditions that may have been typed in pounds (${weights.length})`);
  out('   Saved weight values are ounces. "likely": the client data fits pounds; "review": check by hand.');
  if (weights.length)
    for (const l of table(
      ['Tenant', 'Client', 'Rate card', 'Fee', 'Condition (as billed)', 'Verdict', 'Why'],
      weights.map((f) => [f.tenant, f.client, f.contract, f.fee, f.condition, f.verdict, f.reason]),
    ))
      out(`   ${l}`);
  out();
}

async function main(): Promise<number> {
  try {
    const platform = await getDb();
    process.stderr.write(
      `billing rate card audit (read only) - ${configuredDatabaseKind() === 'postgres' ? 'DATABASE_URL' : 'local PGlite (.data/pglite)'}\n`,
    );
    const all = await listTenantSchemas(platform, { activeOnly: true });
    const unknown = only.filter((x) => !all.includes(x));
    if (unknown.length) throw new Error(`No active WMS schema named ${unknown.join(', ')}`);
    const schemas = only.length ? all.filter((x) => only.includes(x)) : all;
    const names = await tenantNames(platform);
    const audits: TenantAudit[] = [];
    for (const schema of schemas) {
      const audit = await auditRateCardsReadOnly(await getTenantDb(schema));
      audits.push({ schema, tenant: names.get(schema) ?? schema, ...audit });
      process.stderr.write(
        `  ${schema}: ${audit.contracts} rate card(s), ${audit.fees} fee(s), ${audit.tiers.length + audit.families.length + audit.weights.length} finding(s)\n`,
      );
    }
    if (asJson) out(JSON.stringify({ schemas: audits }, null, 2));
    else printReport(audits);
    return audits.some((a) => a.tiers.length + a.families.length + a.weights.length > 0) ? 1 : 0;
  } finally {
    await closeDb();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `billing rate card audit failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  });
