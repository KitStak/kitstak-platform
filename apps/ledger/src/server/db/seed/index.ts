/**
 * `pnpm -F kitstak-ledger db:seed [org-slug]` (docs/ledger/SPEC.md 11), idempotent. Phase 1 runs
 * steps 1 and 2: wipe the org's `ledger` rows under `ledger.allow_purge`, then build the setup through
 * the domain layer: the default chart, terms, numbering and reminders (`writeDefaults`), the
 * items, the Austin tax rate, the WMS and program fee mappings and the demo roles. Phase 2 adds the
 * invoices of step 4 (invoices.ts) and its checks; Phase 10 adds step 3, the opening (opening.ts). Later phases add the rest. Prints row counts at the end.
 */
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { accounts, items, memberRoles, sourceMappings, taxRates } from '@/server/db/schema';
import { asSystem, withOrg } from '@/server/db/scope';
import { writeDefaults } from '@/server/domain/setup';
import { purgeLedgerRows } from '@/server/domain/purge';
import {
  SEED_CUSTOMER_PROFILES,
  SEED_ITEMS,
  SEED_MAPPINGS,
  SEED_ROLES,
  SEED_TAX_RATE,
  seedVendorsFor,
} from './setup-data';
import { seedInvoices } from './invoices';
import { seedOpening } from './opening';
import { seedCollections } from './collections';
import { seedBills } from './bills';
import { seedExpenses } from './expenses';
import { seedBank } from './bank';
import { seedVolume } from './volume';
import { seedClose } from './close';
import { saveCustomer } from '@/server/domain/customers';
import { insertVendor, saveVendor } from '@/server/domain/vendors';
import type { DomainContext } from '@/server/domain/_shared';
import type { Transaction } from '@/server/db';
import { seedSync } from './sync';
import { seedIntegrations } from './integrations';
import { ensureLedgerOnlyOrg, LEDGER_ONLY_SLUG } from './ledger-only-org';
import { seedLedgerOnly } from './ledger-only';
import { pulseBilledSource, syncPulseWithLedger, type PulseSyncOutcome } from './pulse-sync';

loadDotenv({ path: path.resolve(__dirname, '../../../../.env.local'), quiet: true });
loadDotenv({ path: path.resolve(__dirname, '../../../../.env'), quiet: true });

async function findOrg(slug: string): Promise<{ id: string; slug: string }> {
  const result = await asSystem('seed: find the org by slug and its people by email', () =>
    db.execute<{ id: string; slug: string }>(
      sql`select id, slug from core.organization where slug = ${slug} limit 1`,
    ),
  );
  const org = result.rows[0];
  if (!org) throw new Error(`No organization with slug "${slug}". Run the core seed first.`);
  return org;
}

async function seedSetup(orgId: string, slug: string): Promise<void> {
  await withOrg(orgId, () =>
    db.transaction(async (tx) => {
      await purgeLedgerRows(tx, orgId);
      await writeDefaults(tx, orgId);
      const chart = await tx
        .select({ id: accounts.id, number: accounts.number, key: accounts.systemKey })
        .from(accounts)
        .where(eq(accounts.orgId, orgId));
      const byNumber = new Map(chart.map((row) => [row.number, row.id]));
      const salesTax = chart.find((row) => row.key === 'sales_tax');
      const [rate] = await tx
        .insert(taxRates)
        .values({
          orgId,
          name: SEED_TAX_RATE.name,
          rateMillionths: SEED_TAX_RATE.rateMillionths,
          agency: SEED_TAX_RATE.agency,
          accountId: salesTax!.id,
        })
        .returning({ id: taxRates.id });
      const madeItems = await tx
        .insert(items)
        .values(
          SEED_ITEMS.map((item) => ({
            orgId,
            code: item.code,
            name: item.name,
            unitLabel: item.unitLabel,
            defaultPrice: item.price,
            accountId: byNumber.get(item.account)!,
            taxRateId: item.taxed ? rate!.id : null,
          })),
        )
        .returning({ id: items.id, code: items.code });
      const itemId = new Map(madeItems.map((row) => [row.code, row.id]));
      await tx.insert(sourceMappings).values(
        SEED_MAPPINGS.map((mapping) => ({
          orgId,
          source: mapping.source,
          key: mapping.key,
          itemId: itemId.get(mapping.item)!,
        })),
      );
      const people = await tx.execute<{ user_id: string; email: string }>(
        sql`select m.user_id, lower(u.email) as email from core.member m join core."user" u on u.id = m.user_id where m.organization_id = ${orgId}::uuid`,
      );
      const userByEmail = new Map(people.rows.map((row) => [row.email, row.user_id]));
      for (const { email, role } of SEED_ROLES[slug] ?? []) {
        const userId = userByEmail.get(email);
        if (!userId) {
          process.stdout.write(`db:seed - ${email} is not a member of ${slug}, skipped\n`);
          continue;
        }
        await tx.insert(memberRoles).values({ orgId, userId, role }).onConflictDoNothing();
      }
      await seedParties(
        tx,
        { orgId, orgSlug: slug, userId: 'seed', userName: 'Seed', orgRole: 'owner', actorKind: 'system' },
        rate!.id,
      );
    }),
  );
}

/**
 * Step 2 (SPEC 11): customers and vendors. Customers are the org's own `core.customers` rows
 * (never made here); each gets its Ledger profile. Vendors are made up and kept in the shared
 * `core.vendors` by name: a second run finds them and only adds missing kinds, so it is idempotent.
 */
async function seedParties(tx: Transaction, ctx: DomainContext, taxRateId: string): Promise<void> {
  const ids = async (query: ReturnType<typeof sql>) =>
    new Map((await tx.execute<{ key: string; id: string }>(query)).rows.map((row) => [row.key, row.id]));
  const termIds = await ids(
    sql`select lower(name) as key, id from ledger.terms where org_id = ${ctx.orgId}::uuid and active`,
  );
  const accountIds = await ids(
    sql`select number as key, id from ledger.accounts where org_id = ${ctx.orgId}::uuid and archived_at is null`,
  );
  const customerIds = await ids(
    sql`select code as key, id from core.customers where org_id = ${ctx.orgId}::uuid and deleted_at is null`,
  );
  const meta = { seed: true };
  for (const profile of SEED_CUSTOMER_PROFILES[ctx.orgSlug] ?? []) {
    const id = customerIds.get(profile.code);
    if (!id) {
      process.stdout
        .write(`db:seed - customer ${profile.code} is not in core.customers for ${ctx.orgSlug}, skipped
`);
      continue;
    }
    const core = await tx.execute<{ name: string; phone: string | null }>(
      sql`select name, phone from core.customers where id = ${id}::uuid`,
    );
    await saveCustomer(
      tx,
      ctx,
      id,
      {
        code: profile.code,
        name: core.rows[0]!.name,
        phone: core.rows[0]!.phone,
        billingContactName: profile.billingContact,
        billingEmails: profile.billingEmails,
        billingAddress: profile.address,
        termsId: termIds.get(profile.terms.toLowerCase()) ?? null,
        defaultTaxRateId: profile.taxed ? taxRateId : null,
        taxExempt: false,
        exemptionNote: null,
        remindersEnabled: profile.remindersEnabled ?? true,
        notes: null,
      },
      null,
      meta,
    );
  }
  if (!(ctx.orgSlug in SEED_CUSTOMER_PROFILES)) return;
  const vendorIds = await ids(
    sql`select lower(name) as key, id from core.vendors where org_id = ${ctx.orgId}::uuid and archived_at is null and deleted_at is null`,
  );
  for (const vendor of seedVendorsFor(ctx.orgSlug)) {
    const input = {
      name: vendor.name,
      kinds: vendor.kinds,
      email: vendor.email,
      phone: vendor.phone,
      address: {
        line1: '100 Industrial Blvd',
        city: 'Austin',
        region: 'TX',
        postalCode: '78744',
        country: 'US',
      },
      notes: null,
      termsId: termIds.get(vendor.terms.toLowerCase()) ?? null,
      defaultAccountId: accountIds.get(vendor.account) ?? null,
      tracks1099: vendor.tracks1099 ?? false,
      w9OnFile: vendor.w9OnFile ?? false,
    };
    const existing = vendorIds.get(vendor.name.toLowerCase());
    if (existing) await saveVendor(tx, ctx, existing, input, { version: null, mode: 'import', meta });
    else await insertVendor(tx, ctx, input, meta);
  }
}

async function counts(orgId: string): Promise<Record<string, number>> {
  const tables = [
    'accounts',
    'terms',
    'number_sequences',
    'reminder_rules',
    'items',
    'tax_rates',
    'source_mappings',
    'member_roles',
    'customer_profiles',
    'vendor_profiles',
    'invoices',
    'recurring_invoices',
    'journal_entries',
    'payment_applications',
    'payments',
    'deposits',
    'write_offs',
    'disputes',
    'promises',
    'reminder_sends',
    'bills',
    'bill_lines',
    'bill_payments',
    'bill_payment_applications',
    'expenses',
    'expense_lines',
    'reimbursement_payments',
    'bank_accounts',
    'bank_imports',
    'bank_lines',
    'bank_matches',
    'bank_rules',
    'transfers',
    'reconciliations',
    'periods',
    'accruals',
    'close_tasks',
    'close_task_templates',
  ];
  const out: Record<string, number> = {};
  await withOrg(orgId, async () => {
    for (const table of tables) {
      const result = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier('ledger')}.${sql.identifier(table)} where org_id = ${orgId}::uuid`,
      );
      out[table] = result.rows[0]?.n ?? 0;
    }
    const files = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from core.document_files where org_id = ${orgId}::uuid and app = 'ledger'`,
    );
    out.files = files.rows[0]?.n ?? 0;
    const check = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), sql`${accounts.systemKey} is not null`));
    out.system_accounts = check.length;
  });
  return out;
}

/** Step 4 acts as the workspace's seeded Ledger owner (or another seeded role), so each entry has a person behind it. */
async function roleContext(
  org: { id: string; slug: string },
  role: 'owner' | 'bookkeeper' | 'approver' | 'submitter',
): Promise<DomainContext | null> {
  const email = (SEED_ROLES[org.slug] ?? []).find((person) => person.role === role)?.email;
  if (!email) return null;
  const found = await asSystem('seed: find the org by slug and its people by email', () =>
    db.execute<{ id: string; name: string }>(
      sql`select u.id, u.name from core."user" u join core.member m on m.user_id = u.id where m.organization_id = ${org.id}::uuid and lower(u.email) = ${email}`,
    ),
  );
  const person = found.rows[0];
  return person
    ? {
        orgId: org.id,
        orgSlug: org.slug,
        userId: person.id,
        userName: person.name,
        orgRole: role === 'owner' ? 'owner' : 'member',
        actorKind: 'user',
      }
    : null;
}

/** Prints what Pulse's Ledger sync did; a sync that ran and failed stops the seed (not installed or not on the plan is fine). */
async function reportPulseSync(slug: string, when: string, outcome: PulseSyncOutcome): Promise<void> {
  process.stdout
    .write(`db:seed - ${slug} Pulse ${when}: ${outcome.status}, ${outcome.message}${outcome.billedSource ? ` Billed comes from ${outcome.billedSource}.` : ''}
`);
  if (outcome.status === 'failed')
    throw new Error(`Pulse could not be kept in step with Ledger ${when}: ${outcome.message}`);
}

async function main(): Promise<void> {
  const slug =
    process.argv
      .slice(2)
      .find((arg) => !arg.startsWith('--'))
      ?.trim() || 'kitstak';
  if (slug === LEDGER_ONLY_SLUG)
    process.stdout.write(`db:seed - ${slug} core rows: ${JSON.stringify((await ensureLedgerOnlyOrg()).made)}
`);
  const org = await findOrg(slug);
  const billedBefore = await pulseBilledSource(org.id);
  await seedSetup(org.id, org.slug);
  // Pulse still holds billed and cost rows for the books just wiped: its own Ledger sync takes them out of open months.
  const wiped = await syncPulseWithLedger(org);
  await reportPulseSync(slug, 'after the wipe', wiped);
  if (wiped.billedSource !== billedBefore)
    throw new Error(
      `Pulse billed source moved from ${billedBefore} to ${wiped.billedSource} during the wipe.`,
    );
  // `--fresh`: steps 1 and 2 only, the books of a shop that has just started Ledger (e2e flow 11 moves it from QuickBooks).
  if (process.argv.includes('--fresh')) {
    process.stdout
      .write(`db:seed - ${slug} steps 1 and 2 only (fresh books): ${JSON.stringify(await counts(org.id))}
`);
    return;
  }
  const owner = await roleContext(org, 'owner');
  if (owner && org.slug === LEDGER_ONLY_SLUG) {
    const bookkeeper = await roleContext(org, 'bookkeeper');
    if (!bookkeeper) throw new Error('The ledger-only org has no bookkeeper. Check SEED_ROLES.');
    const made = await seedLedgerOnly(owner, bookkeeper);
    process.stdout.write(`db:seed - ${slug} books: ${JSON.stringify(made)}
`);
    const broken = Object.entries(made.checks).filter(([, ok]) => !ok);
    if (broken.length > 0) throw new Error(`Seed checks failed: ${broken.map(([name]) => name).join(', ')}`);
  } else if (owner && org.slug in SEED_CUSTOMER_PROFILES) {
    const opened = await seedOpening(owner);
    process.stdout.write(`db:seed - ${slug} opening: ${JSON.stringify(opened)}
`);
    const unopened = Object.entries(opened.checks).filter(([, ok]) => !ok);
    if (unopened.length > 0)
      throw new Error(`Seed checks failed: ${unopened.map(([name]) => name).join(', ')}`);
    const made = await seedInvoices(owner);
    process.stdout.write(`db:seed - ${slug} invoices: ${JSON.stringify(made)}\n`);
    const broken = Object.entries(made.checks).filter(([, ok]) => !ok);
    if (broken.length > 0) throw new Error(`Seed checks failed: ${broken.map(([name]) => name).join(', ')}`);
    const collected = await seedCollections(owner, await roleContext(org, 'bookkeeper'));
    process.stdout.write(`db:seed - ${slug} collections: ${JSON.stringify(collected)}
`);
    const off = Object.entries(collected.checks).filter(([, ok]) => !ok);
    if (off.length > 0) throw new Error(`Seed checks failed: ${off.map(([name]) => name).join(', ')}`);
    const bookkeeper = await roleContext(org, 'bookkeeper');
    const approver = await roleContext(org, 'approver');
    if (bookkeeper && approver) {
      const billed = await seedBills(owner, bookkeeper, approver);
      process.stdout.write(`db:seed - ${slug} bills: ${JSON.stringify(billed)}
`);
      const wrong = Object.entries(billed.checks).filter(([, ok]) => !ok);
      if (wrong.length > 0) throw new Error(`Seed checks failed: ${wrong.map(([name]) => name).join(', ')}`);
      const submitter = await roleContext(org, 'submitter');
      if (submitter) {
        const spent = await seedExpenses(owner, bookkeeper, approver, submitter);
        process.stdout.write(`db:seed - ${slug} expenses: ${JSON.stringify(spent)}
`);
        const bad = Object.entries(spent.checks).filter(([, ok]) => !ok);
        if (bad.length > 0) throw new Error(`Seed checks failed: ${bad.map(([name]) => name).join(', ')}`);
      }
      const volume = await seedVolume(owner);
      process.stdout.write(`db:seed - ${slug} volume: ${JSON.stringify(volume)}
`);
      const thin = Object.entries(volume.checks).filter(([, ok]) => !ok);
      if (thin.length > 0) throw new Error(`Seed checks failed: ${thin.map(([name]) => name).join(', ')}`);
      const banked = await seedBank(bookkeeper);
      process.stdout.write(`db:seed - ${slug} bank: ${JSON.stringify(banked)}
`);
      const off7 = Object.entries(banked.checks).filter(([, ok]) => !ok);
      if (off7.length > 0) throw new Error(`Seed checks failed: ${off7.map(([name]) => name).join(', ')}`);
      const closed = await seedClose(owner, bookkeeper);
      process.stdout.write(`db:seed - ${slug} close: ${JSON.stringify(closed)}
`);
      const off8 = Object.entries(closed.checks).filter(([, ok]) => !ok);
      if (off8.length > 0) throw new Error(`Seed checks failed: ${off8.map(([name]) => name).join(', ')}`);
      const joined = await seedIntegrations(owner);
      process.stdout.write(`db:seed - ${slug} from other apps: ${JSON.stringify(joined)}
`);
      const off10 = Object.entries(joined.checks).filter(([, ok]) => !ok);
      if (off10.length > 0) throw new Error(`Seed checks failed: ${off10.map(([name]) => name).join(', ')}`);
      const synced = await seedSync(owner);
      process.stdout.write(`db:seed - ${slug} sync: ${JSON.stringify(synced)}
`);
      const off9 = Object.entries(synced.checks).filter(([, ok]) => !ok);
      if (off9.length > 0) throw new Error(`Seed checks failed: ${off9.map(([name]) => name).join(', ')}`);
    }
  }
  // And brings the fresh invoices, bills and expenses in, so Pulse billed matches Ledger per job.
  await reportPulseSync(slug, 'after the seed', await syncPulseWithLedger(org));
  const steps =
    slug === LEDGER_ONLY_SLUG
      ? 'steps 1, 2 and 4 to 7 (setup, customers and vendors, invoices, bills, expenses, bank)'
      : 'steps 1 to 10 (setup, customers and vendors, opening date and balances, invoices, collections, bills, expenses, bank, close, invoices from WMS, Pulse and programs, QuickBooks not connected)';
  process.stdout.write(`db:seed - ${slug} ${steps} done: ${JSON.stringify(await counts(org.id))}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(`db:seed failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
