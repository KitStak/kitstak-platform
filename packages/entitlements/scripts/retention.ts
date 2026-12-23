/**
 * Retention policy CLI (T-26, ADR-022). Staff only; DATABASE_URL must point at the core database.
 * It reads and writes `core.retention_policies` and nothing else: it never deletes or changes
 * customer data. Past its retention end an app's data is only listed as eligible.
 *
 * Usage (from the repo root):
 *   pnpm --filter @kitstak/entitlements retention report [eligible]
 *   pnpm --filter @kitstak/entitlements retention show <org-slug or org id>
 *   pnpm --filter @kitstak/entitlements retention set <org> <app|all> <days> <contract|regulation> [note]
 *   pnpm --filter @kitstak/entitlements retention hold <org> <app|all> <on|off> [note]
 *   pnpm --filter @kitstak/entitlements retention clear <org> <app|all>
 *
 * `set` extends the recovery period for one organization (a row can never shorten it: the longest
 * period that applies wins). `hold` sets or lifts a legal hold: while it is on, the data has no
 * retention end. `clear` removes the organization's row, so the platform default applies again.
 * The platform default itself (90 days) is the row with no organization; changing it is an owner
 * decision made in a reviewed migration, not here.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { createPgClient, schema } from '@kitstak/db/client-pg';
import { MODULES, isModule, type Module } from '../src/modules';
import {
  DEFAULT_RECOVERY_DAYS,
  clearRetentionRow,
  getOrgRetention,
  retentionReport,
  type AppRetention,
} from '../src/retention';

const APPS = `${MODULES.join('|')}|all`;
const USAGE = `Usage:
  report [eligible]
  show <org-slug or org id>
  set <org-slug or org id> <${APPS}> <days> <contract|regulation> [note]
  hold <org-slug or org id> <${APPS}> <on|off> [note]
  clear <org-slug or org id> <${APPS}>`;

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const policies = schema.retentionPolicies;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseApp(raw: string | undefined): Module | null {
  if (raw === 'all') return null;
  if (!raw || !isModule(raw))
    fail(`Unknown app '${raw ?? ''}'. Expected one of: ${MODULES.join(', ')}, all.\n${USAGE}`);
  return raw;
}

function day(date: Date | null): string {
  return date ? date.toISOString().slice(0, 10) : 'no end (legal hold)';
}

function line(row: AppRetention): string {
  const state = row.legalHold ? 'HELD' : row.eligible ? 'ELIGIBLE' : 'in recovery';
  return `${row.module.padEnd(8)} ${row.access.padEnd(9)} ended ${day(row.endedAt)}  retention end ${day(row.endsAt).padEnd(19)} ${state} (${row.recoveryDays} days, ${row.basis})`;
}

async function main(): Promise<void> {
  const [action, ...args] = process.argv.slice(2);
  if (!action || !['report', 'show', 'set', 'hold', 'clear'].includes(action)) fail(USAGE);

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    fail('DATABASE_URL is required (e.g. postgres://postgres:postgres@127.0.0.1:5544/kitstak).');

  const client = createPgClient(connectionString, { applicationName: 'kitstak-retention-cli', max: 1 });
  try {
    if (action === 'report') {
      const onlyEligible = args[0] === 'eligible';
      const rows = (await retentionReport(client.db)).filter((row) => !onlyEligible || row.eligible);
      process.stdout.write(
        `Retention report, ${new Date().toISOString()}: ${rows.length} app(s) ${onlyEligible ? 'past the retention end' : 'in or past the recovery period'}.\n` +
          'Nothing is deleted: eligible means past the retention end and not held (ADR-022).\n',
      );
      for (const row of rows)
        process.stdout.write(`  ${(row.orgSlug ?? row.orgId).padEnd(28)} ${line(row)}\n`);
      return;
    }

    const slug = args[0];
    if (!slug) fail(USAGE);
    const orgs = await client.db
      .select({ id: schema.organization.id, name: schema.organization.name })
      .from(schema.organization)
      .where(
        ORG_ID.test(slug)
          ? eq(schema.organization.id, slug.toLowerCase())
          : eq(schema.organization.slug, slug),
      )
      .limit(1);
    const org = orgs[0];
    if (!org) fail(`No organization with ${ORG_ID.test(slug) ? 'id' : 'slug'} '${slug}'.`);

    if (action === 'show') {
      const rows = await client.db.select().from(policies).where(eq(policies.orgId, org.id));
      process.stdout.write(`Retention for ${org.name} (${slug}, ${org.id}):\n`);
      if (rows.length === 0) process.stdout.write('  No rows of its own: the platform default applies.\n');
      for (const row of rows)
        process.stdout.write(
          `  policy ${(row.module ?? 'all').padEnd(8)} ${row.recoveryDays} days, ${row.basis}${row.legalHold ? ', LEGAL HOLD' : ''}${row.note ? ` · ${row.note}` : ''}\n`,
        );
      const state = await getOrgRetention(client.db, org.id);
      for (const module of MODULES) {
        const entry = state[module];
        process.stdout.write(`  ${entry ? line(entry) : `${module.padEnd(8)} no retention clock`}\n`);
      }
      return;
    }

    const module = parseApp(args[1]);
    const scope = and(
      eq(policies.orgId, org.id),
      module ? eq(policies.module, module) : isNull(policies.module),
    );
    const label = `${module ?? 'every app'} of ${org.name} (${slug})`;

    if (action === 'clear') {
      const cleared = await clearRetentionRow(client.db, org.id, module);
      if (cleared === 'held')
        fail(`A legal hold is on for ${label}. Lift it first: hold <org> <app|all> off.`);
      process.stdout.write(
        cleared === 'cleared'
          ? `Cleared the retention row for ${label}. The platform default applies again.\n`
          : `Nothing to clear for ${label}.\n`,
      );
      return;
    }

    await client.db.transaction(async (tx) => {
      const [existing] = await tx.select().from(policies).where(scope).for('update');
      if (action === 'set') {
        const days = Number(args[2]);
        const basis = args[3];
        if (!Number.isInteger(days) || days < DEFAULT_RECOVERY_DAYS || days > 36500)
          fail(
            `Days must be a whole number from ${DEFAULT_RECOVERY_DAYS} to 36500: a row only extends the recovery period.`,
          );
        if (basis !== 'contract' && basis !== 'regulation')
          fail(`Basis must be contract or regulation.\n${USAGE}`);
        if (existing?.legalHold)
          fail(`A legal hold is on for ${label}. Lift it first: hold <org> <app|all> off.`);
        const note = args.slice(4).join(' ') || null;
        if (existing)
          await tx
            .update(policies)
            .set({ recoveryDays: days, basis, note, updatedAt: new Date() })
            .where(eq(policies.id, existing.id));
        else await tx.insert(policies).values({ orgId: org.id, module, recoveryDays: days, basis, note });
        process.stdout.write(`Recovery period for ${label}: ${days} days (${basis}).\n`);
        return;
      }
      // hold
      const on = args[2];
      if (on !== 'on' && on !== 'off') fail(USAGE);
      const note = args.slice(3).join(' ') || null;
      if (on === 'on') {
        if (existing)
          await tx
            .update(policies)
            .set({ legalHold: true, basis: 'legal_hold', note: note ?? existing.note, updatedAt: new Date() })
            .where(eq(policies.id, existing.id));
        else
          await tx.insert(policies).values({
            orgId: org.id,
            module,
            recoveryDays: DEFAULT_RECOVERY_DAYS,
            basis: 'legal_hold',
            legalHold: true,
            note,
          });
        process.stdout.write(`Legal hold ON for ${label}: its data has no retention end.\n`);
      } else if (existing?.legalHold) {
        // The row keeps its days as a contract term when they extend the default, else it goes.
        if (existing.recoveryDays > DEFAULT_RECOVERY_DAYS)
          await tx
            .update(policies)
            .set({ legalHold: false, basis: 'contract', note: note ?? existing.note, updatedAt: new Date() })
            .where(eq(policies.id, existing.id));
        else await tx.delete(policies).where(eq(policies.id, existing.id));
        process.stdout.write(`Legal hold OFF for ${label}.\n`);
      } else {
        process.stdout.write(`No legal hold is on for ${label}.\n`);
      }
    });
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
