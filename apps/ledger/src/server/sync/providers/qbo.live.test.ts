/**
 * The live QuickBooks sandbox suite: Phase 8's definition of done (docs/ledger/SPEC.md 13, 8.3 to
 * 8.6) proven against a real Intuit sandbox company through the real worker. It skips cleanly
 * without the secrets below or without the database.
 *
 * With them it signs in with the sandbox refresh token, stores the connection the way the OAuth
 * callback does (sealed tokens in `sync_connections`), and then, in one throwaway workspace:
 *   - makes one of every document type in a quiet month and maps only what they use;
 *   - settles the sales tax approach (8.4): tries `item_liability` first (a service item on the tax
 *     liability account) and moves to `clearing_journal` only if QuickBooks refuses it;
 *   - runs `runSyncWorker`: Invoice, CreditMemo, Payment, the zero Payment of an application,
 *     Deposit, the refund and write off, Bill, VendorCredit, BillPayment, Purchase (card and cash),
 *     JournalEntry and Transfer are each created once;
 *   - forces a timeout after an invoice landed and retries with the same requestid: still one;
 *   - updates each type once (Ledger edits where Ledger can edit, the rest by an edit made through the
 *     QuickBooks API that the change feed turns into a conflict, settled by "Send Ledger's version"),
 *     each keeping its Id with a higher SyncToken;
 *   - voids or deletes each type Ledger can void;
 *   - brings in an invoice made in QuickBooks;
 *   - passes the totals check to the cent for the month.
 * The outcome (tax approach, counts, ids) is written to the file named by QBO_LIVE_REPORT, when set,
 * so it can be recorded in SPEC 8.4 and the build log.
 *
 * Secrets (worktree .env.local only, never committed, never production keys): QBO_CLIENT_ID,
 * QBO_CLIENT_SECRET, QBO_SANDBOX_REALM_ID, QBO_SANDBOX_REFRESH_TOKEN (Intuit OAuth playground, for a
 * sandbox company). LEDGER_INTEGRATION_KEY seals the tokens when set. Intuit rotates refresh tokens,
 * so take a fresh one from the playground before each run.
 *
 * Each run uses its own tag on account, customer and vendor names, on account numbers (QuickBooks
 * refuses a number another account holds, and earlier runs stay in the shared sandbox) and on document
 * numbers, and a month between 2000 and 2019 that QuickBooks shows no transactions in (QBO_LIVE_MONTH
 * overrides it), so the sandbox's sample data and earlier runs neither clash nor enter the totals
 * check. A/R, A/P and Undeposited Funds are QuickBooks' own accounts and every run shares them, so an
 * earlier run's documents in the same month would move them; before using a month the run asks the
 * TransactionList report for it and picks another one until one is empty. Nothing is deleted there,
 * but QuickBooks limits how many accounts are active, so the run makes its tagged accounts inactive
 * when it ends (and retires any an earlier stopped run left active before it starts).
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft, type InvoiceInput } from '@/server/domain/invoices';
import { applyCreditNote, editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment, refundCredit, removeApplication } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import { reverseWriteOff, writeOffInvoice } from '@/server/domain/collections';
import { createVendor } from '@/server/domain/vendors';
import { createBill, type BillInput } from '@/server/domain/bills';
import { applyVendorCredit, approveBill, voidBill } from '@/server/domain/bill-approval';
import { recordBillPayment } from '@/server/domain/bill-payments';
import { createExpense } from '@/server/domain/expenses';
import { approveExpense, voidExpense } from '@/server/domain/expense-approval';
import { payReimbursements, voidReimbursementPayment } from '@/server/domain/reimbursements';
import { addBankAccount } from '@/server/domain/bank-settings';
import { recordTransfer } from '@/server/domain/transfers';
import { postManualEntry, reverseManualEntry } from '@/server/domain/journal';
import { createTaxRate } from '@/server/domain/tax-rates';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { finishConnect, startConnect } from '@/server/domain/sync-connection';
import { mappingWizard, saveMapping, type MappingInput } from '@/server/domain/sync-mapping';
import { openConnection } from '@/server/domain/sync-core';
import { bringIntoLedger, readRemoteChanges, resolveConflict } from '@/server/domain/sync-remote';
import { runSyncWorker, type WorkerResult } from '@/server/domain/sync-worker';
import { checkParity } from '@/server/domain/sync-parity';
import type { DomainContext } from '@/server/domain/_shared';
import { setProviderOverride } from '@/server/sync/registry';
import type { TaxMode, Tokens } from '@/server/sync/types';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { QboProvider, QBO_MINOR_VERSION, QBO_URLS } from './qbo';
import { updateCarry, type QboEntity } from './qbo-map';

const env = process.env;
const secrets = Boolean(
  env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET && env.QBO_SANDBOX_REALM_ID && env.QBO_SANDBOX_REFRESH_TOKEN,
);
const live = secrets && (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number) => BigInt(n);
const TAG = randomBytes(3).toString('hex');
/**
 * Three digits added to every account number Ledger creates there (1000 becomes 1000417). Seven
 * characters in all, the shortest account number limit QuickBooks has. Set in beforeAll: it starts
 * from the run tag and moves on to the next three digits until none of the workspace's tagged
 * numbers is held by an account already in the sandbox (active or not, QuickBooks keeps them unique).
 */
let NUMBER_TAG = '';
const NUMBER_TAGS = 1000;
/** The first three digit tag from `start` that makes none of `numbers` meet one in `taken`. */
const freeNumberTag = (start: number, numbers: readonly string[], taken: ReadonlySet<string>): string => {
  for (let step = 0; step < NUMBER_TAGS; step += 1) {
    const tag = String((start + step) % NUMBER_TAGS).padStart(3, '0');
    if (numbers.every((number) => !taken.has(`${number}${tag}`))) return tag;
  }
  throw new Error('Every three digit account number tag is taken in the sandbox.');
};
const FIRST_YEAR = 2000;
const YEARS = 20;
const MONTH_TRIES = 40;
const ACCOUNT_PAGE = 1000;
/** An account name a live run tagged: a space and a six character run tag at the end ("Sales 1d3ec3"). */
const RUN_TAGGED = /\s[0-9a-f]{6}$/;
const randomMonth = (): string => {
  const year = FIRST_YEAR + Math.floor(Math.random() * YEARS);
  return `${year}-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}`;
};
const monthEnd = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};
type ReportRows = {
  readonly Row?: readonly { readonly ColData?: readonly unknown[]; readonly Rows?: ReportRows }[];
};
/** Data rows in a QuickBooks report answer, at any depth (section headers and summaries are not counted). */
const dataRows = (rows: ReportRows | undefined): number =>
  (rows?.Row ?? []).reduce(
    (sum, row) => sum + (row.ColData && row.ColData.length > 0 ? 1 : 0) + dataRows(row.Rows),
    0,
  );
/** Set in beforeAll: the forced QBO_LIVE_MONTH, else a month the sandbox has no transactions in. */
let MONTH = '';
const on = (day: number) => `${MONTH}-${String(day).padStart(2, '0')}`;
const LONG = 600_000;

/** The real provider, with the OAuth code step answered by the refreshed sandbox tokens, and a switch to time out after a write lands. */
class LiveProvider extends QboProvider {
  tokens: Tokens | null = null;
  async exchangeCode(): Promise<Tokens> {
    if (!this.tokens) throw new Error('Sign in first.');
    return this.tokens;
  }
}

describe.skipIf(!live)('QuickBooks Online sandbox, the whole worker (live)', () => {
  const realm = env.QBO_SANDBOX_REALM_ID ?? '';
  let timeoutNext: string | null = null;
  const timedFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    const url = new URL(String(input));
    if (
      timeoutNext &&
      (init?.method ?? 'GET') === 'POST' &&
      url.pathname.endsWith(`/${timeoutNext}`) &&
      !url.searchParams.get('operation')
    ) {
      timeoutNext = null;
      await response.text();
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }
    return response;
  };
  const provider = new LiveProvider({
    clientId: env.QBO_CLIENT_ID ?? '',
    clientSecret: env.QBO_CLIENT_SECRET ?? '',
    redirectUri: env.QBO_REDIRECT_URI ?? 'http://localhost:3700/api/v1/oauth/qbo/callback',
    environment: 'sandbox',
    fetch: timedFetch,
  });
  const report: Record<string, unknown> = { tag: TAG };
  /** How many transactions QuickBooks shows dated in `month` (the TransactionList report, every type). */
  const transactionsIn = async (month: string, accessToken: string): Promise<number> => {
    const url = new URL(`${QBO_URLS.sandbox}/v3/company/${realm}/reports/TransactionList`);
    url.searchParams.set('minorversion', QBO_MINOR_VERSION);
    url.searchParams.set('start_date', `${month}-01`);
    url.searchParams.set('end_date', monthEnd(month));
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    const json = (await response.json()) as { Rows?: ReportRows };
    if (!response.ok)
      throw new Error(`QuickBooks TransactionList for ${month}: ${JSON.stringify(json).slice(0, 500)}`);
    return dataRows(json.Rows);
  };
  /** A month no earlier run (and no sample data) touched, so A/R, A/P and Undeposited Funds move only by this run. */
  const pickQuietMonth = async (accessToken: string): Promise<{ month: string; tried: string[] }> => {
    if (env.QBO_LIVE_MONTH && /^\d{4}-(0[1-9]|1[0-2])$/.test(env.QBO_LIVE_MONTH))
      return { month: env.QBO_LIVE_MONTH, tried: [] };
    const tried: string[] = [];
    while (tried.length < MONTH_TRIES) {
      const month = randomMonth();
      if (tried.includes(month)) continue;
      tried.push(month);
      if ((await transactionsIn(month, accessToken)) === 0) return { month, tried };
    }
    throw new Error(
      `Every month tried in the sandbox already has transactions: ${tried.join(', ')}. Set QBO_LIVE_MONTH to an empty one.`,
    );
  };
  /** A call to the sandbox with a plain access token (before the connection exists, and after the workspace is gone). */
  const sandboxCall = async (
    accessToken: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    query: Record<string, string> = {},
  ): Promise<Record<string, unknown>> => {
    const url = new URL(`${QBO_URLS.sandbox}/v3/company/${realm}/${path}`);
    url.searchParams.set('minorversion', QBO_MINOR_VERSION);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await response.json()) as Record<string, unknown>;
    if (!response.ok) throw new Error(`QuickBooks ${method} ${path}: ${JSON.stringify(json).slice(0, 300)}`);
    return json;
  };
  /**
   * Makes the active accounts whose name passes `mine` inactive. QuickBooks never deletes an account,
   * and its usage limit counts active ones, so each run retires the tagged accounts it made when it
   * ends (and any an earlier, stopped run left active) or the shared sandbox fills up. An account
   * QuickBooks will not retire is counted, not thrown: it does not change this run's result.
   */
  /** Every account number in the sandbox, inactive accounts too. */
  const sandboxAccountNumbers = async (accessToken: string): Promise<Set<string>> => {
    const numbers = new Set<string>();
    for (let start = 1; ; start += ACCOUNT_PAGE) {
      const page = await sandboxCall(accessToken, 'GET', 'query', undefined, {
        query: `select Id, AcctNum from Account where Active in (true, false) startposition ${start} maxresults ${ACCOUNT_PAGE}`,
      });
      const rows = (page.QueryResponse as { Account?: { AcctNum?: string }[] } | undefined)?.Account ?? [];
      for (const row of rows) if (row.AcctNum) numbers.add(row.AcctNum);
      if (rows.length < ACCOUNT_PAGE) break;
    }
    return numbers;
  };
  const retireAccounts = async (
    accessToken: string,
    mine: (name: string) => boolean,
  ): Promise<{ retired: number; kept: number }> => {
    const active: { Id: string; SyncToken: string; Name: string }[] = [];
    for (let start = 1; ; start += ACCOUNT_PAGE) {
      const page = await sandboxCall(accessToken, 'GET', 'query', undefined, {
        query: `select Id, SyncToken, Name from Account where Active = true startposition ${start} maxresults ${ACCOUNT_PAGE}`,
      });
      const rows =
        (page.QueryResponse as { Account?: { Id: string; SyncToken: string; Name: string }[] } | undefined)
          ?.Account ?? [];
      active.push(...rows);
      if (rows.length < ACCOUNT_PAGE) break;
    }
    let retired = 0;
    let kept = 0;
    for (const account of active.filter((row) => mine(row.Name))) {
      try {
        await sandboxCall(accessToken, 'POST', 'account', {
          Id: account.Id,
          SyncToken: account.SyncToken,
          Name: account.Name,
          Active: false,
          sparse: true,
        });
        retired += 1;
      } catch {
        kept += 1;
      }
    }
    return { retired, kept };
  };
  let org: TestOrg;
  let owner: DomainContext;
  let bk: DomainContext;
  let approver: DomainContext;
  let submitter: DomainContext;
  const account: Record<string, string> = {};
  let customer = '';
  let vendor = '';
  let savings = '';
  let taxRate = '';
  const run = async (): Promise<WorkerResult> => runSyncWorker(owner, { limit: 500 });
  const due = () =>
    org.query(
      `update ledger.sync_queue set next_try_at = now() - interval '1 second', claimed_until = null where org_id = $1`,
      [org.orgId],
    );
  const objectOf = async (localType: string, localId: string) => {
    const [row] = await org.query<{
      remote_id: string | null;
      remote_type: string | null;
      remote_sync_token: string | null;
      status: string;
    }>(
      'select remote_id, remote_type, remote_sync_token, status from ledger.sync_objects where org_id = $1 and local_type = $2 and local_id = $3',
      [org.orgId, localType, localId],
    );
    return row ?? null;
  };
  /** A call straight to the sandbox, as a person or another app would make it. */
  const api = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    query: Record<string, string> = {},
  ): Promise<Record<string, unknown>> => {
    const conn = await openConnection(owner, provider);
    const url = new URL(`${QBO_URLS.sandbox}/v3/company/${realm}/${path}`);
    url.searchParams.set('minorversion', QBO_MINOR_VERSION);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${conn.tokens.accessToken}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await response.json()) as Record<string, unknown>;
    if (!response.ok) throw new Error(`QuickBooks ${method} ${path}: ${JSON.stringify(json).slice(0, 500)}`);
    return json;
  };
  const remote = async (entity: string, id: string): Promise<Record<string, unknown> | null> =>
    provider.read(await openConnection(owner, provider), entity, id);
  const invoiceInput = (date: string, price: string, withTax = false): InvoiceInput => ({
    customerId: customer,
    issueDate: date,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: null,
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Kitting',
        quantity: '1',
        unitPrice: price,
        accountId: account['4000']!,
        taxRateId: withTax ? taxRate : null,
        serviceDate: null,
      },
    ],
  });
  const billInput = (date: string, cents: number, kind: 'bill' | 'vendor_credit' = 'bill'): BillInput => ({
    kind,
    vendorId: vendor,
    vendorRef: `${kind === 'bill' ? 'B' : 'VC'}-${TAG}-${cents}`,
    billDate: date,
    dueDate: null,
    termsId: null,
    memo: null,
    lines: [
      {
        description: 'Boxes',
        accountId: account['5200']!,
        quantity: null,
        unitPrice: null,
        amountCents: B(cents),
      },
    ],
  });
  const sendNewInvoice = async (date: string, price: string, withTax = false) => {
    const id = await createInvoiceDraft(bk, 'invoice', invoiceInput(date, price, withTax));
    await sendInvoice(bk, id, { email: false });
    return id;
  };
  const expense = async (
    kind: 'card' | 'reimbursement',
    paidFrom: string | null,
    cents: number,
    merchant: string,
    day: number,
  ) => {
    const made = await createExpense(
      submitter,
      {
        kind,
        spentOn: on(day),
        merchant,
        paidFromAccountId: paidFrom,
        amountCents: B(cents),
        memo: null,
        lines: [{ accountId: account['5200']!, amountCents: B(cents) }],
      },
      { submit: { approverId: approver.userId } },
    );
    await approveExpense(approver, made.id);
    return made.id;
  };
  /** The change feed is eventually consistent in QuickBooks: ask again for up to two minutes. */
  const feedUntil = async (enough: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await readRemoteChanges(owner, { force: true, settleSeconds: 0 });
      if (await enough()) return;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    throw new Error('The QuickBooks change feed did not show the change within two minutes.');
  };
  let docs: Record<string, string> = {};

  beforeAll(async () => {
    vi.stubEnv('RESEND_API_KEY', '');
    try {
      provider.tokens = await provider.refresh({
        realmId: realm,
        tokens: {
          accessToken: '',
          refreshToken: env.QBO_SANDBOX_REFRESH_TOKEN!,
          accessExpiresAt: '',
          refreshExpiresAt: '',
        },
      });
    } catch (error) {
      // Intuit rotates refresh tokens, so the one in .env.local works for one run only.
      throw new Error(
        `QuickBooks refused QBO_SANDBOX_REFRESH_TOKEN (${error instanceof Error ? error.message : String(error)}). Take a fresh one from the Intuit OAuth playground for this sandbox company.`,
      );
    }
    const picked = await pickQuietMonth(provider.tokens.accessToken);
    MONTH = picked.month;
    report.month = MONTH;
    report.monthsTried = picked.tried;
    // Earlier runs that stopped before their afterAll can leave tagged accounts active; retire them so the account limit holds.
    report.leftoverAccounts = await retireAccounts(
      provider.tokens.accessToken,
      (name) => RUN_TAGGED.test(name) && !name.endsWith(` ${TAG}`),
    );
    setProviderOverride(provider);
    org = await createTestOrg('qbo-live');
    owner = await org.member('owner', 'Live Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(
      `update ledger.settings set timezone = 'UTC', receipt_required_above_cents = 100000000 where org_id = $1`,
      [org.orgId],
    );
    const roles: Record<string, DomainContext> = {};
    for (const role of ['bookkeeper', 'approver', 'submitter'] as const) {
      roles[role] = await org.member('member', `Live ${role}`);
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        roles[role]!.userId,
        role,
      ]);
    }
    bk = roles.bookkeeper!;
    approver = roles.approver!;
    submitter = roles.submitter!;
    // Account ids never change, so the map by Ledger's own numbers is read before the numbers are tagged below.
    for (const row of await org.query<{ id: string; number: string }>(
      'select id, number from ledger.accounts where org_id = $1',
      [org.orgId],
    ))
      account[row.number] = row.id;
    // Document numbers carry the run tag, so the timeout test counts only this run's invoice by DocNumber.
    await org.query(`update ledger.number_sequences set prefix = prefix || $2 || '-' where org_id = $1`, [
      org.orgId,
      TAG,
    ]);
    const profile = {
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    };
    customer = await createCustomer(owner, {
      ...profile,
      code: `L${TAG}`.toUpperCase().slice(0, 8),
      name: `Ledger Live Customer ${TAG}`,
      billingEmails: [`ap-${TAG}@example.com`],
    });
    vendor = await createVendor(owner, {
      name: `Ledger Live Vendor ${TAG}`,
      kinds: ['supplier'],
      email: `ar-${TAG}@example.com`,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: account['5200']!,
      tracks1099: false,
      w9OnFile: false,
    });
    const savingsId = await addBankAccount(owner, { name: `Savings ${TAG}`, kind: 'bank', last4: '7001' });
    savings = (
      await org.query<{ account_id: string }>('select account_id from ledger.bank_accounts where id = $1', [
        savingsId,
      ])
    )[0]!.account_id;
    taxRate = await createTaxRate(owner, {
      name: `State ${TAG}`,
      rateMillionths: 60_000,
      accountId: null,
      agency: 'State revenue office',
    });
    const ledgerNumbers = (
      await org.query<{ number: string }>(
        `select number from ledger.accounts where org_id = $1 and system_key is distinct from 'ar' and system_key is distinct from 'ap' and system_key is distinct from 'undeposited'`,
        [org.orgId],
      )
    ).map((row) => row.number);
    NUMBER_TAG = freeNumberTag(
      parseInt(TAG, 16),
      ledgerNumbers,
      await sandboxAccountNumbers(provider.tokens.accessToken),
    );
    report.numberTag = NUMBER_TAG;
    // Last, once every account the run uses exists (the savings account above too): names and numbers carry the run tag, so
    // nothing Ledger maps or creates there matches the sample company or an earlier run. QuickBooks keeps an account number
    // unique, and the wizard matches by number first, so an untagged 1001 would meet an earlier run's 1001.
    await org.query(
      `update ledger.accounts set name = case when name like '% ' || $2 then name else name || ' ' || $2 end, number = number || $3
        where org_id = $1 and system_key is distinct from 'ar' and system_key is distinct from 'ap' and system_key is distinct from 'undeposited'`,
      [org.orgId, TAG, NUMBER_TAG],
    );
    const untagged = await org.query<{ number: string }>(
      `select number from ledger.accounts where org_id = $1 and system_key is distinct from 'ar' and system_key is distinct from 'ap' and system_key is distinct from 'undeposited' and number not like '%' || $2`,
      [org.orgId, NUMBER_TAG],
    );
    expect(untagged).toEqual([]);
  }, LONG);

  afterAll(async () => {
    if (provider.tokens) {
      try {
        report.retiredAccounts = await retireAccounts(provider.tokens.accessToken, (name) =>
          name.endsWith(` ${TAG}`),
        );
      } catch (error) {
        // The next run retires them as leftovers.
        report.retiredAccounts = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    setProviderOverride(null);
    vi.unstubAllEnvs();
    await org?.destroy();
    if (env.QBO_LIVE_REPORT) writeFileSync(env.QBO_LIVE_REPORT, JSON.stringify(report, null, 2));
  });

  it(
    'connects like the OAuth callback does and keeps the tokens sealed',
    async () => {
      const started = await startConnect(owner);
      const state = new URL(started.url).searchParams.get('state')!;
      const outcome = await finishConnect(owner, {
        code: 'sandbox',
        realmId: realm,
        state,
        nonce: started.nonce,
      });
      expect(outcome.kind).toBe('connected');
      const [row] = await org.query<{ access_token_enc: string; status: string }>(
        'select access_token_enc, status from ledger.sync_connections where org_id = $1',
        [org.orgId],
      );
      expect(row!.status).toBe('connected');
      expect(row!.access_token_enc).toMatch(/^v1\./);
      expect(row!.access_token_enc).not.toContain(provider.tokens!.accessToken);
      report.company = outcome.kind === 'connected' ? outcome.companyName : null;
    },
    LONG,
  );

  it(
    'creates every document type once and settles the sales tax approach',
    async () => {
      const invoice = await sendNewInvoice(on(3), '1200.00', true);
      const paid = await recordPayment(bk, {
        customerId: customer,
        receivedOn: on(4),
        method: 'check',
        reference: '4471',
        amountCents: B(50000),
        depositToAccountId: account['1000']!,
        memo: null,
        applications: [{ invoiceId: invoice, amountCents: B(50000) }],
      });
      const loose = await recordPayment(bk, {
        customerId: customer,
        receivedOn: on(5),
        method: 'check',
        reference: null,
        amountCents: B(30000),
        depositToAccountId: null,
        memo: null,
        applications: [{ invoiceId: invoice, amountCents: B(20000) }],
      });
      const deposit = await makeDeposit(bk, {
        paymentIds: [loose.id],
        depositedOn: on(6),
        bankAccountId: account['1000']!,
        feeCents: B(150),
        feeAccountId: account['6800']!,
        memo: null,
      });
      const refund = await refundCredit(bk, {
        from: { kind: 'payment', id: loose.id },
        amountCents: B(5000),
        refundedOn: on(7),
        bankAccountId: account['1000']!,
        method: 'check',
        reference: null,
        memo: null,
      });
      const writeOff = await writeOffInvoice(owner, {
        invoiceId: invoice,
        amountCents: B(2500),
        date: on(8),
        accountId: null,
        reason: 'Small difference',
      });
      const appliedNote = await createInvoiceDraft(bk, 'credit_note', invoiceInput(on(9), '100.00'));
      await sendInvoice(bk, appliedNote, { email: false });
      const second = await sendNewInvoice(on(9), '400.00');
      await applyCreditNote(bk, appliedNote, second, B(10000));
      const editable = await sendNewInvoice(on(9), '300.00');
      const creditNote = await createInvoiceDraft(bk, 'credit_note', invoiceInput(on(9), '60.00'));
      await sendInvoice(bk, creditNote, { email: false });
      const bill = await createBill(bk, billInput(on(10), 40000), {
        submit: { approverId: approver.userId },
      });
      await approveBill(approver, bill.id);
      const appliedCredit = await createBill(bk, billInput(on(10), 4000, 'vendor_credit'), {
        submit: { approverId: approver.userId },
      });
      await approveBill(approver, appliedCredit.id);
      await applyVendorCredit(bk, appliedCredit.id, bill.id, B(4000));
      const billPayment = await recordBillPayment(bk, {
        vendorId: vendor,
        paidOn: on(12),
        accountId: account['1000']!,
        method: 'check',
        reference: '1188',
        memo: null,
        applications: [{ billId: bill.id, amountCents: B(10000) }],
      });
      const loneBill = await createBill(bk, billInput(on(11), 21000), {
        submit: { approverId: approver.userId },
      });
      await approveBill(approver, loneBill.id);
      const vendorCredit = await createBill(bk, billInput(on(11), 2500, 'vendor_credit'), {
        submit: { approverId: approver.userId },
      });
      await approveBill(approver, vendorCredit.id);
      const card = await expense('card', account['2100']!, 4599, 'Uline', 13);
      const cash = await expense('card', account['1000']!, 1875, 'Post office', 13);
      const ownMoney = await expense('reimbursement', null, 990, 'Tape gun', 14);
      const paidBackExpense = await expense('reimbursement', null, 1500, 'Hardware store', 14);
      const paidBack = await payReimbursements(bk, {
        expenseIds: [paidBackExpense],
        paidOn: on(15),
        accountId: account['1000']!,
        method: 'ach',
        reference: null,
        memo: null,
      });
      const transfer = await recordTransfer(bk, {
        fromAccountId: account['1000']!,
        toAccountId: savings,
        transferredOn: on(16),
        amountCents: B(2500),
        memo: 'Move',
      });
      const manualNumber = await postManualEntry(bk, {
        date: on(17),
        memo: 'Rent fix',
        lines: [
          { accountId: account['6000']!, debitCents: B(9900), creditCents: B(0), memo: null },
          { accountId: account['1000']!, debitCents: B(0), creditCents: B(9900), memo: null },
        ],
      });
      const manual = (
        await org.query<{ id: string }>(
          'select id from ledger.journal_entries where org_id = $1 and number = $2',
          [org.orgId, manualNumber],
        )
      )[0]!.id;
      docs = {
        invoice,
        paid: paid.id,
        loose: loose.id,
        deposit,
        refund: refund.id,
        writeOff: writeOff.id,
        appliedNote,
        second,
        editable,
        creditNote,
        bill: bill.id,
        appliedCredit: appliedCredit.id,
        billPayment: billPayment.id,
        loneBill: loneBill.id,
        vendorCredit: vendorCredit.id,
        card,
        cash,
        ownMoney,
        paidBack: paidBack.id,
        transfer: transfer.id,
        manual,
        manualNumber,
      };

      // Map: QuickBooks' own A/R, A/P and Undeposited Funds by role; everything the month uses is created; the rest waits.
      const wizard = await mappingWizard(owner);
      const accounts = wizard.accounts.map((row) => ({
        id: row.id,
        choice:
          row.suggestion.kind === 'match' &&
          ['ar', 'customer_credit', 'ap', 'undeposited'].includes(row.systemKey ?? '')
            ? row.suggestion.remoteId
            : row.used
              ? 'create'
              : 'skip',
      }));
      const mapping = (taxMode: TaxMode): MappingInput => ({
        accounts,
        terms: [],
        parties: wizard.parties.map((row) => ({ kind: row.kind, id: row.id, choice: 'create' })),
        openings: [],
        startDate: `${MONTH}-01`,
        taxMode,
      });
      await saveMapping(owner, mapping('item_liability'));
      let taxMode: TaxMode = 'item_liability';
      let first = await run();
      const taxed = await objectOf('invoice', invoice);
      if (taxed?.status !== 'synced') {
        const [queued] = await org.query<{ last_error: string | null }>(
          'select last_error from ledger.sync_queue where org_id = $1 and local_id = $2',
          [org.orgId, invoice],
        );
        report.itemLiabilityRefusal = queued?.last_error ?? null;
        taxMode = 'clearing_journal';
        const again = await mappingWizard(owner);
        await saveMapping(owner, {
          ...mapping('clearing_journal'),
          accounts: again.accounts.map((row) => ({
            id: row.id,
            choice: row.current ?? accounts.find((choice) => choice.id === row.id)?.choice ?? 'skip',
          })),
          parties: again.parties.map((row) => ({
            kind: row.kind,
            id: row.id,
            choice: row.current ?? 'create',
          })),
        });
        await due();
        first = await run();
      }
      report.taxMode = taxMode;
      expect(first).toMatchObject({ failed: 0, parked: 0, conflicts: 0 });
      expect(await org.query('select 1 from ledger.sync_queue where org_id = $1', [org.orgId])).toEqual([]);

      const expected: [string, string, string][] = [
        ['invoice', invoice, 'Invoice'],
        ['credit_note', creditNote, 'CreditMemo'],
        ['payment', paid.id, 'Payment'],
        ['deposit', deposit, 'Deposit'],
        ['refund', refund.id, 'JournalEntry'],
        ['write_off', writeOff.id, 'CreditMemo'],
        ['bill', bill.id, 'Bill'],
        ['vendor_credit', vendorCredit.id, 'VendorCredit'],
        ['bill_payment', billPayment.id, 'BillPayment'],
        ['expense', card, 'Purchase'],
        ['expense', cash, 'Purchase'],
        ['reimbursement', ownMoney, 'JournalEntry'],
        ['reimbursement_payment', paidBack.id, 'JournalEntry'],
        ['transfer', transfer.id, 'Transfer'],
        ['manual', manual, 'JournalEntry'],
      ];
      const created: Record<string, string> = {};
      for (const [localType, localId, entity] of expected) {
        const object = await objectOf(localType, localId);
        expect(object, localType).toMatchObject({ status: 'synced', remote_type: entity });
        expect(await remote(entity, object!.remote_id!), `${localType} is in QuickBooks`).not.toBeNull();
        created[`${localType}:${localId}`] = object!.remote_id!;
      }
      // The applications go as zero amount Payment and BillPayment.
      const [application] = await org.query<{ id: string }>(
        'select id from ledger.payment_applications where org_id = $1 and credit_note_id = $2',
        [org.orgId, appliedNote],
      );
      expect(await objectOf('credit_application', application!.id)).toMatchObject({
        status: 'synced',
        remote_type: 'Payment',
      });
      const [vendorApplication] = await org.query<{ id: string }>(
        'select id from ledger.bill_payment_applications where org_id = $1 and vendor_credit_id = $2',
        [org.orgId, appliedCredit.id],
      );
      expect(await objectOf('vendor_credit_application', vendorApplication!.id)).toMatchObject({
        status: 'synced',
        remote_type: 'BillPayment',
      });
      expect((await remote('Purchase', created[`expense:${card}`]!))!.PaymentType).toBe('CreditCard');
      expect((await remote('Purchase', created[`expense:${cash}`]!))!.PaymentType).toBe('Cash');
      report.created = created;
    },
    LONG,
  );

  it(
    'retries a timeout after the invoice landed with the same requestid, and QuickBooks keeps one',
    async () => {
      const id = await sendNewInvoice(on(20), '777.00');
      const [head] = await org.query<{ number: string }>(
        'select number from ledger.invoices where org_id = $1 and id = $2',
        [org.orgId, id],
      );
      const count = async () =>
        (
          (
            await api('GET', 'query', undefined, {
              query: `select * from Invoice where DocNumber = '${head!.number}'`,
            })
          ).QueryResponse as { Invoice?: unknown[] }
        ).Invoice?.length ?? 0;
      timeoutNext = 'invoice';
      expect((await run()).failed).toBe(1);
      expect(await count()).toBe(1);
      await due();
      expect((await run()).pushed).toBe(1);
      expect(await count()).toBe(1);
      report.timeoutRetry = 'one invoice';
    },
    LONG,
  );

  it(
    'updates every type once under the same Id with a higher SyncToken',
    async () => {
      const before = new Map<string, number>();
      const types: [string, string, string][] = [
        ['invoice', docs.editable!, 'Invoice'],
        ['credit_note', docs.creditNote!, 'CreditMemo'],
        ['payment', docs.paid!, 'Payment'],
        ['deposit', docs.deposit!, 'Deposit'],
        ['refund', docs.refund!, 'JournalEntry'],
        ['write_off', docs.writeOff!, 'CreditMemo'],
        ['bill', docs.loneBill!, 'Bill'],
        ['vendor_credit', docs.vendorCredit!, 'VendorCredit'],
        ['bill_payment', docs.billPayment!, 'BillPayment'],
        ['expense', docs.card!, 'Purchase'],
        ['expense', docs.cash!, 'Purchase'],
        ['reimbursement', docs.ownMoney!, 'JournalEntry'],
        ['reimbursement_payment', docs.paidBack!, 'JournalEntry'],
        ['transfer', docs.transfer!, 'Transfer'],
        ['manual', docs.manual!, 'JournalEntry'],
      ];
      for (const [localType, localId] of types)
        before.set(localId, Number((await objectOf(localType, localId))!.remote_sync_token));
      // Ledger edits: an open invoice and credit note change, and a payment is unapplied.
      for (const id of [docs.editable!, docs.creditNote!]) {
        const doc = await readInvoiceDocument(owner, id);
        await editSentInvoice(
          bk,
          id,
          invoiceInput(on(9), id === docs.editable ? '450.00' : '75.00'),
          doc.version,
        );
      }
      const [application] = await org.query<{ id: string }>(
        'select id from ledger.payment_applications where org_id = $1 and payment_id = $2 and removed_at is null',
        [org.orgId, docs.paid],
      );
      await removeApplication(bk, application!.id);
      expect(await run()).toMatchObject({ pushed: 3, failed: 0, conflicts: 0 });
      // The rest: someone moves the date through the QuickBooks API; the change feed makes a conflict; Ledger's version goes back.
      const rest = types.slice(3);
      for (const [localType, localId, entity] of rest) {
        const id = (await objectOf(localType, localId))!.remote_id!;
        const current = (await remote(entity, id))!;
        // A sparse edit still carries what QuickBooks requires on every update (a Deposit refuses one without DepositToAccountRef).
        await api('POST', entity.toLowerCase(), {
          ...updateCarry(entity as QboEntity, current),
          Id: id,
          SyncToken: current.SyncToken,
          sparse: true,
          TxnDate: on(27),
        });
      }
      const openConflicts = async () =>
        org.query<{ id: string; local_id: string }>(
          `select id, local_id from ledger.remote_changes where org_id = $1 and status = 'open' and kind = 'changed_in_remote'`,
          [org.orgId],
        );
      await feedUntil(async () => (await openConflicts()).length >= rest.length);
      const open = await openConflicts();
      expect(open.map((row) => row.local_id).sort()).toEqual(rest.map(([, localId]) => localId).sort());
      for (const change of open) await resolveConflict(owner, change.id, 'send_ledger');
      expect(await run()).toMatchObject({ pushed: rest.length, failed: 0, conflicts: 0 });
      for (const [localType, localId, entity] of types) {
        const object = (await objectOf(localType, localId))!;
        const row = (await remote(entity, object.remote_id!))!;
        expect(String(row.Id), localType).toBe(object.remote_id);
        expect(Number(row.SyncToken), localType).toBeGreaterThan(before.get(localId)!);
        expect(row.TxnDate, localType).not.toBe(on(27));
      }
      expect(
        (await remote('Invoice', (await objectOf('invoice', docs.editable!))!.remote_id!))!.TotalAmt,
      ).toBe(450);
    },
    LONG,
  );

  it(
    'voids or deletes every type Ledger can void',
    async () => {
      const targets: [string, string, string][] = [
        ['credit_note', docs.creditNote!, 'CreditMemo'],
        ['write_off', docs.writeOff!, 'CreditMemo'],
        ['bill', docs.loneBill!, 'Bill'],
        ['vendor_credit', docs.vendorCredit!, 'VendorCredit'],
        ['expense', docs.card!, 'Purchase'],
        ['expense', docs.cash!, 'Purchase'],
        ['reimbursement_payment', docs.paidBack!, 'JournalEntry'],
        ['reimbursement', docs.ownMoney!, 'JournalEntry'],
      ];
      const ids = new Map<string, string>();
      for (const [localType, localId] of targets)
        ids.set(localId, (await objectOf(localType, localId))!.remote_id!);
      await voidInvoice(bk, docs.creditNote!, 'Entered for the wrong customer');
      await reverseWriteOff(owner, docs.writeOff!);
      await voidBill(bk, docs.loneBill!, 'Duplicate');
      await voidBill(bk, docs.vendorCredit!, 'Sent twice');
      await voidExpense(bk, docs.card!, 'Charged back');
      await voidExpense(bk, docs.cash!, 'Returned');
      await voidReimbursementPayment(bk, docs.paidBack!, 'Wrong account');
      await voidExpense(bk, docs.ownMoney!, 'Paid by card after all');
      await reverseManualEntry(bk, docs.manualNumber!, on(17));
      expect(await run()).toMatchObject({ voided: targets.length, pushed: 1, failed: 0, conflicts: 0 });
      for (const [localType, localId, entity] of targets) {
        const row = await remote(entity, ids.get(localId)!);
        expect(
          row === null || row.Voided === true || Number(row.TotalAmt ?? 0) === 0,
          `${localType} is void or gone in QuickBooks`,
        ).toBe(true);
      }
      report.voided = Object.fromEntries(ids);
    },
    LONG,
  );

  it(
    'brings in an invoice made in QuickBooks, and the totals match to the cent for the month',
    async () => {
      const customerRemote = (
        await org.query<{ remote_id: string }>(
          `select remote_id from ledger.sync_objects where org_id = $1 and local_type = 'customer' and local_id = $2`,
          [org.orgId, customer],
        )
      )[0]!.remote_id;
      const item = (
        await org.query<{ remote_id: string }>(
          `select remote_id from ledger.sync_objects where org_id = $1 and local_type = 'account_item' limit 1`,
          [org.orgId],
        )
      )[0]!.remote_id;
      const made = (
        await api('POST', 'invoice', {
          DocNumber: `Q${TAG}`,
          TxnDate: on(21),
          CustomerRef: { value: customerRemote },
          Line: [
            {
              DetailType: 'SalesItemLineDetail',
              Amount: 250,
              Description: 'Rush order',
              SalesItemLineDetail: {
                ItemRef: { value: item },
                Qty: 1,
                UnitPrice: 250,
                TaxCodeRef: { value: 'NON' },
              },
            },
          ],
        })
      ).Invoice as { Id: string };
      const madeRow = async () =>
        (
          await org.query<{ id: string }>(
            `select id from ledger.remote_changes where org_id = $1 and status = 'open' and kind = 'made_in_remote' and remote_id = $2`,
            [org.orgId, made.Id],
          )
        )[0];
      await feedUntil(async () => Boolean(await madeRow()));
      const brought = await bringIntoLedger(owner, (await madeRow())!.id);
      expect(brought.localType).toBe('invoice');
      expect(await objectOf('invoice', brought.localId)).toMatchObject({
        remote_id: made.Id,
        status: 'synced',
      });
      const posts = await run();
      expect(posts.pushed).toBe(0);
      const parity = await checkParity(owner, MONTH);
      report.parity = {
        matches: parity.matches,
        compared: parity.compared,
        differences: parity.differences.map((row) => [row.remoteName, row.differenceCents]),
      };
      expect(parity.error).toBeNull();
      expect(parity.differences).toEqual([]);
      expect(parity.matches).toBe(true);
    },
    LONG,
  );
});
