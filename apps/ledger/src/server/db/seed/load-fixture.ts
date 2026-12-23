/**
 * The performance load fixture (docs/ledger/SPEC.md 14, "Performance"): a throwaway workspace on the
 * local database with 20,000 sent invoices, 60,000 payments and 10,000 approved bills spread over the
 * last 3 years, so the timing test (`src/server/domain/perf.db.test.ts`) measures Home, Invoices,
 * aging, send, statement import and close against a shop with real history.
 *
 * Documents go in by the thousand with set based inserts (they are plain rows), but every journal
 * entry still goes through `postEntry` (the one writer of the books), so the journal, the month
 * totals and the database triggers are the real ones. Stored balances are written as the payments
 * leave them: the oldest 18,000 invoices are paid in 3 payments, the newest 2,000 are 60% paid in 3
 * payments, so 2,000 invoices stay open across every aging bucket.
 *
 * Idempotent: a finished fixture is found by its slug and reused. `fresh` drops it and builds it
 * again. Local databases only. Run it with `pnpm db:load-fixture [--fresh | --drop]`.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { asSystem, withOrg } from '@/server/db/scope';
import { insertCustomer } from '@/server/domain/customers';
import { insertVendor } from '@/server/domain/vendors';
import { ensureLedgerSetup } from '@/server/domain/setup';
import {
  billApproved,
  invoiceSent,
  paymentReceived,
  postEntry,
  type EntryDraft,
} from '@/server/domain/posting';
import type { DomainContext } from '@/server/domain/_shared';
import { addDays, todayInZone } from '@/lib/dates';

export const LOAD_FIXTURE_SLUG = 'ledger-load-fixture';

/** SPEC 14: 20,000 invoices, 60,000 payments, 10,000 bills, 3 years. */
export const LOAD_SIZES = {
  invoices: 20_000,
  payments: 60_000,
  bills: 10_000,
  days: 3 * 365,
  customers: 250,
  vendors: 40,
} as const;

/** The newest invoices left part paid (3 payments of 20% each), so open AR sits in every bucket. */
const OPEN_INVOICES = 2_000;
const PAYMENTS_PER_INVOICE = 3;
const CHUNK = 500;

export interface LoadFixture {
  readonly orgId: string;
  readonly ctx: DomainContext;
  readonly built: boolean;
  readonly seconds: number;
  readonly counts: {
    readonly invoices: number;
    readonly payments: number;
    readonly bills: number;
    readonly journalEntries: number;
  };
}

function assertLocal(): void {
  if (process.env.NODE_ENV === 'production') throw new Error('The load fixture is for local databases only.');
  const url = process.env.DATABASE_URL ?? process.env.DIRECT_URL ?? '';
  const host = url ? new URL(url).hostname : '';
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host))
    throw new Error(`The load fixture only writes to a local database, not "${host || 'none'}".`);
}

/** A small seeded random generator (mulberry32), so every build has the same amounts. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (value: number, width = 6): string => String(value).padStart(width, '0');
const minDate = (a: string, b: string): string => (a < b ? a : b);

async function findOrg(): Promise<{ id: string; ownerId: string | null; done: boolean } | null> {
  const result = await asSystem('load fixture: find the throwaway workspace by its slug and its owner', () =>
    db.execute<{ id: string; owner: string | null; done: boolean }>(
      sql`select o.id, (select m.user_id from core.member m where m.organization_id = o.id and m.role = 'owner' limit 1) as owner,
                 coalesce((o.metadata::jsonb ->> 'loadFixtureDone')::boolean, false) as done
            from core.organization o where o.slug = ${LOAD_FIXTURE_SLUG} limit 1`,
    ),
  );
  const row = result.rows[0];
  return row ? { id: row.id, ownerId: row.owner, done: row.done } : null;
}

/** Removes the fixture workspace, its owner and every Ledger row (the org cascade). */
export async function dropLoadFixture(): Promise<boolean> {
  assertLocal();
  const found = await findOrg();
  if (!found) return false;
  await asSystem('load fixture: remove the throwaway workspace and its owner', async () => {
    await db.execute(sql`delete from core.organization where id = ${found.id}::uuid`);
    if (found.ownerId) await db.execute(sql`delete from core."user" where id = ${found.ownerId}::uuid`);
  });
  return true;
}

function contextFor(orgId: string, userId: string): DomainContext {
  return {
    orgId,
    orgSlug: LOAD_FIXTURE_SLUG,
    userId,
    userName: 'Load Fixture Owner',
    orgRole: 'owner',
    actorKind: 'user',
  };
}

async function makeOrg(): Promise<DomainContext> {
  const orgId = randomUUID();
  const userId = randomUUID();
  await asSystem('load fixture: make the throwaway workspace and its owner in core', async () => {
    await db.execute(
      sql`insert into core.organization (id, name, slug, created_at, metadata)
          values (${orgId}::uuid, 'Load Fixture Logistics', ${LOAD_FIXTURE_SLUG}, now(), ${JSON.stringify({ demo: true, loadFixture: true })})`,
    );
    await db.execute(
      sql`insert into core."user" (id, name, email, email_verified, created_at, updated_at) values (${userId}::uuid, 'Load Fixture Owner', ${`owner+${orgId.slice(0, 8)}@load-fixture.example`}, true, now(), now())`,
    );
    await db.execute(
      sql`insert into core.member (id, organization_id, user_id, role, created_at) values (${randomUUID()}::uuid, ${orgId}::uuid, ${userId}::uuid, 'owner', now())`,
    );
  });
  await ensureLedgerSetup(orgId);
  await withOrg(orgId, () =>
    db.execute(sql`update ledger.settings set timezone = 'UTC' where org_id = ${orgId}::uuid`),
  );
  return contextFor(orgId, userId);
}

async function accountOf(tx: Transaction, orgId: string, type: 'revenue' | 'expense'): Promise<string[]> {
  const result = await tx.execute<{ id: string }>(
    sql`select id from ledger.accounts where org_id = ${orgId}::uuid and type = ${type} and archived_at is null and system_key is null order by number limit 3`,
  );
  if (result.rows.length === 0) throw new Error(`The default chart has no ${type} account.`);
  return result.rows.map((row) => row.id);
}

async function makeParties(ctx: DomainContext): Promise<{ customers: string[]; vendors: string[] }> {
  return withOrg(ctx.orgId, () =>
    db.transaction(async (tx) => {
      const customers: string[] = [];
      for (let n = 1; n <= LOAD_SIZES.customers; n += 1) {
        customers.push(
          await insertCustomer(tx, ctx, {
            code: `LC${pad(n, 4)}`,
            name: `Load Customer ${pad(n, 4)}`,
            phone: null,
            billingContactName: null,
            billingEmails: [`ap${n}@load-customer.example`],
            billingAddress: null,
            termsId: null,
            defaultTaxRateId: null,
            taxExempt: false,
            exemptionNote: null,
            remindersEnabled: false,
            notes: null,
          }),
        );
      }
      const vendors: string[] = [];
      for (let n = 1; n <= LOAD_SIZES.vendors; n += 1) {
        vendors.push(
          await insertVendor(tx, ctx, {
            name: `Load Vendor ${pad(n, 3)}`,
            kinds: ['supplier'],
            email: null,
            phone: null,
            address: null,
            notes: null,
            termsId: null,
            defaultAccountId: null,
            tracks1099: false,
            w9OnFile: false,
          }),
        );
      }
      return { customers, vendors };
    }),
  );
}

interface InvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly customerId: string;
  readonly issueDate: string;
  readonly lines: readonly {
    readonly accountId: string;
    readonly cents: bigint;
    readonly description: string;
  }[];
  readonly totalCents: bigint;
  readonly payments: readonly {
    readonly id: string;
    readonly number: string;
    readonly date: string;
    readonly cents: bigint;
  }[];
}

/** Every invoice of the fixture with its payments, oldest first. Pure over the seed. */
function planInvoices(
  start: string,
  today: string,
  customers: readonly string[],
  revenue: readonly string[],
): InvoiceRow[] {
  const next = random(20_000);
  const rows: InvoiceRow[] = [];
  let paymentNo = 0;
  for (let i = 0; i < LOAD_SIZES.invoices; i += 1) {
    const issueDate = minDate(addDays(start, Math.floor((i * LOAD_SIZES.days) / LOAD_SIZES.invoices)), today);
    const first = BigInt(10_000 + Math.floor(next() * 400_000));
    const second = BigInt(2_000 + Math.floor(next() * 90_000));
    const totalCents = first + second;
    const open = i >= LOAD_SIZES.invoices - OPEN_INVOICES;
    const share = open ? (totalCents * BigInt(20)) / BigInt(100) : totalCents / BigInt(PAYMENTS_PER_INVOICE);
    const payments = Array.from({ length: PAYMENTS_PER_INVOICE }, (_, k) => {
      paymentNo += 1;
      const cents =
        !open && k === PAYMENTS_PER_INVOICE - 1
          ? totalCents - share * BigInt(PAYMENTS_PER_INVOICE - 1)
          : share;
      return {
        id: randomUUID(),
        number: `LP-${pad(paymentNo)}`,
        date: minDate(addDays(issueDate, (open ? 5 : 10) * (k + 1)), today),
        cents,
      };
    });
    rows.push({
      id: randomUUID(),
      number: `LI-${pad(i + 1)}`,
      customerId: customers[i % customers.length]!,
      issueDate,
      lines: [
        { accountId: revenue[0]!, cents: first, description: 'Pallet storage' },
        {
          accountId: revenue[(i % revenue.length) as number]!,
          cents: second,
          description: 'Pick and pack orders',
        },
      ],
      totalCents,
      payments,
    });
  }
  return rows;
}

const ids = (values: readonly string[]) => sql`${`{${values.join(',')}}`}::uuid[]`;
const texts = (values: readonly string[]) =>
  sql`${`{${values.map((value) => `"${value.replace(/"/g, '\\"')}"`).join(',')}}`}::text[]`;
const dates = (values: readonly string[]) => sql`${`{${values.join(',')}}`}::date[]`;
const cents = (values: readonly bigint[]) => sql`${`{${values.join(',')}}`}::bigint[]`;
const ints = (values: readonly number[]) => sql`${`{${values.join(',')}}`}::int[]`;

/** Posts each draft and stamps the document with its entry (one statement per chunk). */
async function postAll(
  tx: Transaction,
  ctx: DomainContext,
  table: 'invoices' | 'payments' | 'bills',
  drafts: readonly EntryDraft[],
): Promise<void> {
  const docIds: string[] = [];
  const entryIds: string[] = [];
  for (const draft of drafts) {
    const posted = await postEntry(tx, ctx, draft);
    docIds.push(draft.sourceId!);
    entryIds.push(posted.entryId);
  }
  await tx.execute(
    sql`update ${sql.raw(`ledger.${table}`)} d set last_entry_id = s.entry_id from unnest(${ids(docIds)}, ${ids(entryIds)}) as s(doc_id, entry_id)
         where d.org_id = ${ctx.orgId}::uuid and d.id = s.doc_id`,
  );
}

async function loadInvoices(
  ctx: DomainContext,
  rows: readonly InvoiceRow[],
  undeposited: string,
): Promise<void> {
  for (let at = 0; at < rows.length; at += CHUNK) {
    const chunk = rows.slice(at, at + CHUNK);
    await withOrg(ctx.orgId, () =>
      db.transaction(async (tx) => {
        const applied = chunk.map((row) => row.payments.reduce((sum, p) => sum + p.cents, BigInt(0)));
        await tx.execute(
          sql`insert into ledger.invoices (id, org_id, kind, number, status, customer_id, issue_date, due_date, subtotal_cents, tax_cents, total_cents, applied_cents, balance_cents,
                                           reminders_enabled, sent_at, sent_by, source, created_by, updated_by)
              select s.id, ${ctx.orgId}::uuid, 'invoice', s.number, case when s.total = s.applied then 'paid' else 'partially_paid' end, s.customer_id, s.issue_date, s.issue_date + 30,
                     s.total, 0, s.total, s.applied, s.total - s.applied, false, s.issue_date::timestamptz, ${ctx.userId}::uuid, 'system', ${ctx.userId}::uuid, ${ctx.userId}::uuid
                from unnest(${ids(chunk.map((r) => r.id))}, ${texts(chunk.map((r) => r.number))}, ${ids(chunk.map((r) => r.customerId))}, ${dates(chunk.map((r) => r.issueDate))},
                            ${cents(chunk.map((r) => r.totalCents))}, ${cents(applied)}) as s(id, number, customer_id, issue_date, total, applied)`,
        );
        const lines = chunk.flatMap((row) =>
          row.lines.map((line, index) => ({ invoiceId: row.id, position: index, ...line })),
        );
        await tx.execute(
          sql`insert into ledger.invoice_lines (org_id, invoice_id, position, description, quantity, unit_price, amount_cents, account_id)
              select ${ctx.orgId}::uuid, s.invoice_id, s.position, s.description, 1, s.amount / 100.0, s.amount, s.account_id
                from unnest(${ids(lines.map((l) => l.invoiceId))}, ${ints(lines.map((l) => l.position))}, ${texts(lines.map((l) => l.description))},
                            ${cents(lines.map((l) => l.cents))}, ${ids(lines.map((l) => l.accountId))}) as s(invoice_id, position, description, amount, account_id)`,
        );
        await postAll(
          tx,
          ctx,
          'invoices',
          chunk.map((row) =>
            invoiceSent({
              id: row.id,
              customerId: row.customerId,
              date: row.issueDate,
              totalCents: row.totalCents,
              lines: row.lines.map((line) => ({
                accountId: line.accountId,
                amountCents: line.cents,
                taxCents: BigInt(0),
              })),
            }),
          ),
        );
        const payments = chunk.flatMap((row) =>
          row.payments.map((payment) => ({ ...payment, customerId: row.customerId, invoiceId: row.id })),
        );
        await tx.execute(
          sql`insert into ledger.payments (id, org_id, kind, number, customer_id, received_on, method, amount_cents, deposit_to_account_id, unapplied_cents, source, created_by, updated_by)
              select s.id, ${ctx.orgId}::uuid, 'received', s.number, s.customer_id, s.received_on, 'ach', s.amount, ${undeposited}::uuid, 0, 'system', ${ctx.userId}::uuid, ${ctx.userId}::uuid
                from unnest(${ids(payments.map((p) => p.id))}, ${texts(payments.map((p) => p.number))}, ${ids(payments.map((p) => p.customerId))}, ${dates(payments.map((p) => p.date))},
                            ${cents(payments.map((p) => p.cents))}) as s(id, number, customer_id, received_on, amount)`,
        );
        await tx.execute(
          sql`insert into ledger.payment_applications (org_id, payment_id, invoice_id, amount_cents, applied_on, created_by)
              select ${ctx.orgId}::uuid, s.payment_id, s.invoice_id, s.amount, s.applied_on, ${ctx.userId}::uuid
                from unnest(${ids(payments.map((p) => p.id))}, ${ids(payments.map((p) => p.invoiceId))}, ${cents(payments.map((p) => p.cents))}, ${dates(payments.map((p) => p.date))})
                     as s(payment_id, invoice_id, amount, applied_on)`,
        );
        await postAll(
          tx,
          ctx,
          'payments',
          payments.map((p) =>
            paymentReceived({
              id: p.id,
              customerId: p.customerId,
              date: p.date,
              amountCents: p.cents,
              applications: [{ invoiceId: p.invoiceId, amountCents: p.cents }],
              depositTo: { id: undeposited },
            }),
          ),
        );
      }),
    );
  }
}

async function loadBills(
  ctx: DomainContext,
  start: string,
  today: string,
  vendors: readonly string[],
  expense: readonly string[],
): Promise<void> {
  const next = random(10_000);
  for (let at = 0; at < LOAD_SIZES.bills; at += CHUNK) {
    const chunk = Array.from({ length: Math.min(CHUNK, LOAD_SIZES.bills - at) }, (_, k) => {
      const i = at + k;
      return {
        id: randomUUID(),
        number: `LB-${pad(i + 1)}`,
        vendorId: vendors[i % vendors.length]!,
        vendorRef: `R${pad(i + 1)}`,
        date: minDate(addDays(start, Math.floor((i * LOAD_SIZES.days) / LOAD_SIZES.bills)), today),
        accountId: expense[i % expense.length]!,
        cents: BigInt(5_000 + Math.floor(next() * 250_000)),
      };
    });
    await withOrg(ctx.orgId, () =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`insert into ledger.bills (id, org_id, kind, number, vendor_id, vendor_name, vendor_ref, bill_date, due_date, status, total_cents, balance_cents, approved_at, approved_by, source, created_by, updated_by)
              select s.id, ${ctx.orgId}::uuid, 'bill', s.number, s.vendor_id, (select v.name from core.vendors v where v.id = s.vendor_id), s.vendor_ref, s.bill_date, s.bill_date + 30, 'approved', s.amount, s.amount, s.bill_date::timestamptz,
                     ${ctx.userId}::uuid, 'system', ${ctx.userId}::uuid, ${ctx.userId}::uuid
                from unnest(${ids(chunk.map((b) => b.id))}, ${texts(chunk.map((b) => b.number))}, ${ids(chunk.map((b) => b.vendorId))}, ${texts(chunk.map((b) => b.vendorRef))},
                            ${dates(chunk.map((b) => b.date))}, ${cents(chunk.map((b) => b.cents))}) as s(id, number, vendor_id, vendor_ref, bill_date, amount)`,
        );
        await tx.execute(
          sql`insert into ledger.bill_lines (org_id, bill_id, position, description, account_id, amount_cents)
              select ${ctx.orgId}::uuid, s.bill_id, 0, 'Supplies', s.account_id, s.amount
                from unnest(${ids(chunk.map((b) => b.id))}, ${ids(chunk.map((b) => b.accountId))}, ${cents(chunk.map((b) => b.cents))}) as s(bill_id, account_id, amount)`,
        );
        await postAll(
          tx,
          ctx,
          'bills',
          chunk.map((b) =>
            billApproved({
              id: b.id,
              vendorId: b.vendorId,
              date: b.date,
              totalCents: b.cents,
              lines: [{ accountId: b.accountId, amountCents: b.cents }],
            }),
          ),
        );
      }),
    );
  }
}

async function countsOf(orgId: string): Promise<LoadFixture['counts']> {
  const result = await withOrg(orgId, () =>
    db.execute<{ invoices: number; payments: number; bills: number; entries: number }>(
      sql`select (select count(*)::int from ledger.invoices where org_id = ${orgId}::uuid) as invoices,
                 (select count(*)::int from ledger.payments where org_id = ${orgId}::uuid) as payments,
                 (select count(*)::int from ledger.bills where org_id = ${orgId}::uuid) as bills,
                 (select count(*)::int from ledger.journal_entries where org_id = ${orgId}::uuid) as entries`,
    ),
  );
  const row = result.rows[0]!;
  return { invoices: row.invoices, payments: row.payments, bills: row.bills, journalEntries: row.entries };
}

/** Finds the finished fixture, or builds it (a few minutes). `fresh` drops it first. */
export async function ensureLoadFixture(
  options: { readonly fresh?: boolean; readonly log?: (line: string) => void } = {},
): Promise<LoadFixture> {
  assertLocal();
  const log = options.log ?? (() => undefined);
  const began = Date.now();
  if (options.fresh) await dropLoadFixture();
  const found = await findOrg();
  if (found?.done && found.ownerId) {
    return {
      orgId: found.id,
      ctx: contextFor(found.id, found.ownerId),
      built: false,
      seconds: 0,
      counts: await countsOf(found.id),
    };
  }
  if (found) await dropLoadFixture(); // a build that stopped half way
  const ctx = await makeOrg();
  log(`load fixture: workspace ${ctx.orgId}`);
  const today = todayInZone('UTC');
  const start = addDays(today, -LOAD_SIZES.days);
  const { customers, vendors } = await makeParties(ctx);
  const { revenue, expense, undeposited } = await withOrg(ctx.orgId, () =>
    db.transaction(async (tx) => {
      const holding = await tx.execute<{ id: string }>(
        sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = 'undeposited' limit 1`,
      );
      return {
        revenue: await accountOf(tx, ctx.orgId, 'revenue'),
        expense: await accountOf(tx, ctx.orgId, 'expense'),
        undeposited: holding.rows[0]!.id,
      };
    }),
  );
  log(`load fixture: ${customers.length} customers and ${vendors.length} vendors`);
  const invoices = planInvoices(start, today, customers, revenue);
  await loadInvoices(ctx, invoices, undeposited);
  log(
    `load fixture: ${invoices.length} invoices and ${invoices.length * PAYMENTS_PER_INVOICE} payments posted`,
  );
  await loadBills(ctx, start, today, vendors, expense);
  log(`load fixture: ${LOAD_SIZES.bills} bills posted`);
  // Fresh statistics, so the planner sees the real table sizes (refused quietly where the role may not).
  await withOrg(ctx.orgId, () => db.execute(sql`analyze ledger.journal_lines`)).catch(() =>
    log('load fixture: analyze skipped (the database role may not run it)'),
  );
  await asSystem('load fixture: mark the throwaway workspace finished', () =>
    db.execute(
      sql`update core.organization set metadata = ${JSON.stringify({ demo: true, loadFixture: true, loadFixtureDone: true })} where id = ${ctx.orgId}::uuid`,
    ),
  );
  return {
    orgId: ctx.orgId,
    ctx,
    built: true,
    seconds: Math.round((Date.now() - began) / 1000),
    counts: await countsOf(ctx.orgId),
  };
}
