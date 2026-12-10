/**
 * Fail soft on a database that has Ledger and nothing else (docs/ledger/SPEC.md 13): `@kitstak/db`
 * and the Ledger migrations only, no `crm`, `wms`, `pm` or `pulse` schema. Build it with
 * `scripts/ledger-only-db.ts` and run with DATABASE_URL pointing at it:
 *
 *   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5544/kitstak_ledger_only \
 *     npx vitest run src/server/domain/ledger-only.db.test.ts
 *
 * Every reader of a sibling app answers "not here" (null, an empty list or available false) and
 * never throws, while Ledger's own work (an invoice sent, the home tiles, the bridge reads other apps
 * use) goes on. Skipped on any database that has a sibling schema, so the normal dev run passes by.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  feedForPulse,
  getAttentionCount,
  getCustomerBalance,
  getMoneyTiles,
  getPastDueCustomers,
  getSetupSignals,
  ledgerAvailability,
  ledgerHasSentInvoices,
  listOpenInvoices,
  type BridgeExecutor,
} from '@kitstak/ledger-bridge';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import {
  approvedBillsNotDrafted,
  listWmsBillsToDraft,
  readWmsBill,
  wmsBillSchema,
} from '@/server/domain/wms-bills';
import {
  poLineFacts,
  searchPoLines,
  wmsBillsNotInvoiced,
  wmsPurchaseSchema,
} from '@/server/domain/wms-purchase-orders';
import {
  pulseEarnedBilled,
  pulseJobLabels,
  pulseJobOptions,
  pulseJobsAvailable,
  pulseMonthState,
  pulseReadyToBill,
} from '@/server/domain/pulse-jobs';
import { crewAvailability } from '@/server/domain/crew-hours';
import { closeTaskLinks, projectsAvailable, projectsForTasks } from '@/server/domain/projects-tasks';
import { programsToBill } from '@/server/domain/program-invoices';
import { siblingFacts } from '@/server/domain/close-checks';
import { moneyHeadline, needsYou } from '@/server/domain/home';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const SIBLINGS = ['crm', 'wms', 'pm', 'pulse'] as const;

async function ledgerOnlyDatabase(): Promise<boolean> {
  if (!(await databaseReady())) return false;
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    const result = await client.query<{ n: number }>(
      'select count(*)::int as n from pg_namespace where nspname = any($1::text[])',
      [SIBLINGS],
    );
    return result.rows[0]?.n === 0;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const ready = (await ledgerOnlyDatabase()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const RANDOM_UUID = '00000000-0000-4000-8000-000000000001';

describe.skipIf(!ready)('Ledger on a database with no sibling apps (integration)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let customerId: string;
  let pool: pg.Pool;
  let bridge: BridgeExecutor;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    bridge = drizzle(pool) as unknown as BridgeExecutor;
    org = await createTestOrg('ledger-only');
    owner = await org.member('owner', 'Only Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    const [account] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4100'`,
      [org.orgId],
    );
    customerId = await createCustomer(owner, {
      code: 'TDL',
      name: 'Tideline Supply',
      billingEmails: ['ap@tideline.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: false,
      notes: null,
    });
    const invoiceId = await createInvoiceDraft(owner, 'invoice', {
      customerId,
      issueDate: addDays(today, -50),
      termsId: null,
      dueDate: addDays(today, -20),
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description: 'Storage',
          quantity: '1',
          unitPrice: '980.00',
          accountId: account!.id,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    await sendInvoice(owner, invoiceId, { email: false });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
    await pool?.end();
  });

  it('has no sibling schema at all', async () => {
    const rows = await org.query<{ nspname: string }>(
      'select nspname from pg_namespace where nspname = any($1::text[])',
      [SIBLINGS],
    );
    expect(rows).toEqual([]);
  });

  it('answers "no WMS" from every WMS reader without throwing', async () => {
    await expect(wmsBillSchema(owner)).resolves.toBeNull();
    await expect(readWmsBill(owner, RANDOM_UUID)).resolves.toBeNull();
    await expect(listWmsBillsToDraft(owner)).resolves.toBeNull();
    await expect(approvedBillsNotDrafted(owner)).resolves.toEqual([]);
    await expect(wmsPurchaseSchema(owner)).resolves.toBeNull();
    await expect(searchPoLines(owner, 'carton')).resolves.toEqual([]);
    await expect(poLineFacts(owner, [RANDOM_UUID])).resolves.toBeNull();
    await expect(wmsBillsNotInvoiced(owner, today.slice(0, 7))).resolves.toBeNull();
  });

  it('answers "no Pulse" from every Pulse reader without throwing', async () => {
    await expect(pulseJobsAvailable(owner)).resolves.toBe(false);
    await expect(pulseJobOptions(owner)).resolves.toEqual([]);
    expect((await pulseJobLabels(owner, [RANDOM_UUID])).size).toBe(0);
    await expect(pulseMonthState(owner, today.slice(0, 7))).resolves.toBeNull();
    await expect(pulseReadyToBill(owner, customerId)).resolves.toBeNull();
    await expect(pulseEarnedBilled(owner, today)).resolves.toBeNull();
  });

  it('answers "no Projects, no Programs, no Crew" without throwing', async () => {
    await expect(projectsAvailable(owner)).resolves.toBe(false);
    await expect(projectsForTasks(owner)).resolves.toMatchObject({ available: false });
    expect((await closeTaskLinks(owner, [RANDOM_UUID])).size).toBe(0);
    await expect(programsToBill(owner)).resolves.toEqual({ available: false });
    await expect(crewAvailability(owner)).resolves.toEqual({ available: false });
  });

  it('shows the close step facts as nothing to check from the siblings', async () => {
    const facts = await siblingFacts(owner, today.slice(0, 7), 'http://localhost:3500');
    expect(facts.wms).toBeNull();
    expect(facts.pulse).toBeNull();
  });

  it("keeps Ledger's own home working", async () => {
    const headline = await moneyHeadline(owner);
    expect(headline).toBeTruthy();
    await expect(needsYou(owner)).resolves.toBeTruthy();
  });

  it('serves the bridge reads other apps use, from Ledger alone', async () => {
    const who = { orgId: org.orgId, userId: owner.userId };
    await expect(ledgerAvailability(bridge)).resolves.toEqual({ available: true });
    const balance = await getCustomerBalance(bridge, who, { coreCustomerId: customerId });
    expect(balance).toMatchObject({
      available: true,
      moneyHidden: false,
      balanceCents: '98000',
      openCount: 1,
    });
    const open = await listOpenInvoices(bridge, who, { coreCustomerId: customerId });
    expect(open.available && open.invoices.length).toBe(1);
    await expect(getMoneyTiles(bridge, who)).resolves.toMatchObject({ available: true });
    await expect(getAttentionCount(bridge, who)).resolves.toMatchObject({ available: true });
    await expect(getSetupSignals(bridge, org.orgId)).resolves.not.toBeNull();
    const late = await getPastDueCustomers(bridge, org.orgId, { minDays: 10 });
    expect(late).toEqual({
      available: true,
      customers: [{ coreCustomerId: customerId, daysPastDue: 20, pastDueCount: 1 }],
    });
    await expect(ledgerHasSentInvoices(bridge, org.orgId)).resolves.toBe(true);
    await expect(feedForPulse(bridge, org.orgId, { from: addDays(today, -90), to: today })).resolves.toEqual(
      expect.any(Array),
    );
  });
});
