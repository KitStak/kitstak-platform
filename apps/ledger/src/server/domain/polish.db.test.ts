/**
 * Phase 10, polish and proof, on the real database with the guard on (docs/ledger/SPEC.md 7.2,
 * 7.3, 11, 13 "10. Polish"):
 *   - the move from QuickBooks: opening date, a trial balance that must balance, open invoices and
 *     bills that must match the old books to the cent (short and over both refused), and a finish
 *     that closes Before Ledger for good (no reopen, no new date);
 *   - document imports are all or nothing, a second run of the same file is all unchanged, and an
 *     exported file read back in is all unchanged too;
 *   - sample data loads and clears with the books balanced and exactly as they were;
 *   - Settings, General saves, refuses a stale save and a made up time zone, and is logged;
 *   - the audit log filters by area.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { db } from '@/server/db';
import { mapHeaders } from '@/lib/csv/headers';
import { DOC_STREAM_DEFS } from '@/server/csv/doc-streams';
import { ensureBankAccounts } from '@/server/domain/bank-core';
import { createCustomer } from '@/server/domain/customers';
import { createVendor } from '@/server/domain/vendors';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { checkDocImport, commitImport } from '@/server/domain/doc-import';
import { exportBookFile, exportEverything } from '@/server/domain/doc-exports';
import { finishOpening, getOpening, setOpeningDate } from '@/server/domain/opening';
import { reopenMonth } from '@/server/domain/close';
import { trialBalance } from '@/server/domain/reports';
import { clearSample, loadSample, sampleState } from '@/server/domain/sample';
import { getGeneralSettings, saveGeneralSettings } from '@/server/domain/general-settings';
import { auditLog, cashInOut, generalLedger } from '@/server/domain/report-reads';
import { isDomainError } from '@/server/errors';
import { addMonths } from '@/lib/calc/close';
import { monthEnd } from '@/lib/calc/accrual';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
/** The opening date: the last day of the month three months back. */
const OPENING_MONTH = addMonths(today.slice(0, 7), -3);
const OPENING = monthEnd(OPENING_MONTH);

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message };
    throw error;
  }
}

interface World {
  org: TestOrg;
  owner: DomainContext;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Polish Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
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
  await createCustomer(owner, {
    ...profile,
    code: 'HARB',
    name: 'Harbor Polish Roast',
    billingEmails: ['ap@harbor.example'],
  });
  await createCustomer(owner, {
    ...profile,
    code: 'APEX',
    name: 'Apex Polish Threads',
    billingEmails: ['ap@apex.example'],
  });
  const [supplies] = await org.query<{ id: string }>(
    `select id from ledger.accounts where org_id = $1 and number = '5200'`,
    [org.orgId],
  );
  await createVendor(owner, {
    name: 'Ridgeway Polish Packaging',
    kinds: ['supplier'],
    email: null,
    phone: null,
    address: null,
    notes: null,
    termsId: null,
    defaultAccountId: supplies!.id,
    tracks1099: false,
    w9OnFile: false,
  });
  return { org, owner };
}

const balanceOf = async (
  ctx: DomainContext,
  number: string,
  asOf: string,
): Promise<{ debit: bigint; credit: bigint }> => {
  const report = await trialBalance(ctx, asOf);
  const row = report.rows.find((entry) => entry.number === number);
  return { debit: BigInt(row?.debitCents ?? '0'), credit: BigInt(row?.creditCents ?? '0') };
};

/** Paid out of the bank and card today: the payroll run, 4521.30. The imported card expense waits for approval, so it has not posted. */
const OUT_TODAY = '452130';

const csv = (...lines: string[]) => `${lines.join('\n')}\n`;

describe.skipIf(!ready)('moving from QuickBooks (7.2)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('ledger-polish-move');
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  it('needs an opening date before balances come in', async () => {
    await setOpeningDate(w.owner, OPENING);
    const state = await getOpening(w.owner);
    expect(state.openingDate).toBe(OPENING);
    expect(state.finishedMonth).toBeNull();
    expect(state.balancesPosted).toBe(false);
  });

  it('refuses a trial balance that does not balance, naming the gap, and posts one that does', async () => {
    const lopsided = await checkDocImport(w.owner, {
      stream: 'opening_balances',
      fileName: 'tb.csv',
      text: csv('Account,Debit,Credit,As of', `1000,15000.00,,${OPENING}`, `3000,,14000.00,${OPENING}`),
    });
    expect(lopsided.counts.create).toBe(0);
    expect(lopsided.counts.error).toBe(2);
    expect((await failure(commitImport(w.owner, lopsided.batchId, { skipBadRows: true })))?.code).toBe(
      'VALIDATION',
    );

    const leavesInAr = await checkDocImport(w.owner, {
      stream: 'opening_balances',
      fileName: 'tb.csv',
      text: csv('Account,Debit,Credit,As of', `1100,500.00,,${OPENING}`, `3000,,500.00,${OPENING}`),
    });
    expect(leavesInAr.counts.error).toBe(2);

    const good = await checkDocImport(w.owner, {
      stream: 'opening_balances',
      fileName: 'tb.csv',
      text: csv(
        'Account,Debit,Credit,As of',
        `1000 Checking,15000.00,,${OPENING}`,
        `1500,4200.00,,${OPENING}`,
        `3000,,19200.00,${OPENING}`,
      ),
    });
    expect(good.counts).toMatchObject({ create: 3, error: 0 });
    await commitImport(w.owner, good.batchId, { skipBadRows: false });
    expect(await balanceOf(w.owner, '1000', OPENING)).toEqual({ debit: BigInt(1500000), credit: BigInt(0) });
    expect(await balanceOf(w.owner, '3000', OPENING)).toEqual({ debit: BigInt(0), credit: BigInt(1920000) });
    expect((await getOpening(w.owner)).balancesPosted).toBe(true);

    const again = await checkDocImport(w.owner, {
      stream: 'opening_balances',
      fileName: 'tb.csv',
      text: csv(
        'Account,Debit,Credit,As of',
        `1000 Checking,15000.00,,${OPENING}`,
        `1500,4200.00,,${OPENING}`,
        `3000,,19200.00,${OPENING}`,
      ),
    });
    expect(again.counts).toMatchObject({ create: 0, unchanged: 3 });
  });

  it('keeps the opening date once balances are dated on it', async () => {
    expect((await failure(setOpeningDate(w.owner, monthEnd(addMonths(OPENING_MONTH, -1)))))?.code).toBe(
      'CONFLICT',
    );
  });

  const invoicesFile = csv(
    'Num,Customer,Date,Due,Amount,Open balance',
    `1042,Harbor Polish Roast,${OPENING_MONTH}-05,${OPENING_MONTH}-20,1500.00,400.00`,
    `1043,APEX,${OPENING_MONTH}-10,${OPENING},250.50,250.50`,
  );

  it('refuses open invoices that do not match the old books to the cent, short or over', async () => {
    const none = await checkDocImport(w.owner, {
      stream: 'open_invoices',
      fileName: 'ar.csv',
      text: invoicesFile,
    });
    expect(none.counts.create).toBe(0);
    const over = await checkDocImport(w.owner, {
      stream: 'open_invoices',
      fileName: 'ar.csv',
      text: invoicesFile,
      options: { expectedCents: '65000' },
    });
    expect(over.counts).toMatchObject({ create: 0, error: 2 });
    const overMessage = await failure(commitImport(w.owner, over.batchId, { skipBadRows: true }));
    expect(overMessage?.message).toContain('$0.50 over');
    const short = await checkDocImport(w.owner, {
      stream: 'open_invoices',
      fileName: 'ar.csv',
      text: invoicesFile,
      options: { expectedCents: '65100' },
    });
    expect((await failure(commitImport(w.owner, short.batchId, { skipBadRows: true })))?.message).toContain(
      '$0.50 short',
    );
    expect((await getOpening(w.owner)).openInvoices.count).toBe(0);
  });

  it('brings in open invoices and bills that match, into Money owed to you and Bills to pay', async () => {
    const invoices = await checkDocImport(w.owner, {
      stream: 'open_invoices',
      fileName: 'ar.csv',
      text: invoicesFile,
      options: { expectedCents: '65050' },
    });
    expect(invoices.counts).toMatchObject({ create: 2, error: 0 });
    await commitImport(w.owner, invoices.batchId, { skipBadRows: false });
    const bills = await checkDocImport(w.owner, {
      stream: 'open_bills',
      fileName: 'ap.csv',
      text: csv(
        'Vendor,Num,Date,Due,Amount,Open balance',
        `Ridgeway Polish Packaging,R-77,${OPENING_MONTH}-12,${OPENING},800.00,800.00`,
        `Ridgeway Polish Packaging,R-78,${OPENING_MONTH}-15,${OPENING},300.00,120.25`,
      ),
      options: { expectedCents: '92025' },
    });
    expect(bills.counts).toMatchObject({ create: 2, error: 0 });
    await commitImport(w.owner, bills.batchId, { skipBadRows: false });

    const state = await getOpening(w.owner);
    expect(state.openInvoices).toEqual({ count: 2, totalCents: BigInt(65050) });
    expect(state.openBills).toEqual({ count: 2, totalCents: BigInt(92025) });
    expect(await balanceOf(w.owner, '1100', OPENING)).toEqual({ debit: BigInt(65050), credit: BigInt(0) });
    expect(await balanceOf(w.owner, '2000', OPENING)).toEqual({ debit: BigInt(0), credit: BigInt(92025) });
    const report = await trialBalance(w.owner, OPENING);
    expect(report.balanced).toBe(true);
    expect(report.totalDebitCents).toBe('2012025');
  });

  it('finishes the opening: Before Ledger is closed for good and never reopens', async () => {
    const done = await finishOpening(w.owner);
    expect(done.month).toBe(`${OPENING_MONTH}-01`);
    const [period] = await w.org.query<{ status: string; before_ledger: boolean }>(
      `select status, before_ledger from ledger.periods where org_id = $1 and period_month = $2::date`,
      [w.org.orgId, done.month],
    );
    expect(period).toEqual({ status: 'closed', before_ledger: true });
    expect((await getOpening(w.owner)).finishedMonth).not.toBeNull();
    expect(await failure(reopenMonth(w.owner, OPENING_MONTH, 'Fix a balance'))).not.toBeNull();
    expect((await failure(finishOpening(w.owner)))?.code).toBe('CONFLICT');
    expect((await failure(setOpeningDate(w.owner, OPENING)))?.code).toBe('CONFLICT');
    expect((await failure(setOpeningDate(w.owner, monthEnd(addMonths(OPENING_MONTH, -1)))))?.code).toBe(
      'CONFLICT',
    );
    // The database refuses too, for a month before the opening month.
    await expect(
      w.org.query(`update ledger.periods set status = 'open' where org_id = $1 and before_ledger`, [
        w.org.orgId,
      ]),
    ).rejects.toThrow();
  });

  it('logs the move under the Opening area of the audit log', async () => {
    const page = await auditLog(w.owner, {
      area: 'opening',
      from: addMonths(today.slice(0, 7), -1) + '-01',
      to: today,
    });
    expect(page.rows.map((row) => row.verb).sort()).toEqual([
      'opening.balances',
      'opening.dated',
      'opening.finished',
    ]);
    const imports = await auditLog(w.owner, {
      area: 'import',
      from: addMonths(today.slice(0, 7), -1) + '-01',
      to: today,
    });
    expect(imports.rows.every((row) => row.verb.startsWith('import.'))).toBe(true);
    expect(imports.rows.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!ready)('document imports (7.3)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('ledger-polish-docs');
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  const draftCount = async () =>
    Number(
      (
        await w.org.query<{ n: string }>(
          `select count(*)::text as n from ledger.invoices where org_id = $1 and status = 'draft' and deleted_at is null`,
          [w.org.orgId],
        )
      )[0]!.n,
    );

  it('saves nothing when any row has a problem', async () => {
    const text = csv(
      'Invoice ref,Customer,Issue date,Description,Quantity,Unit price',
      `D-1,HARB,${today},Kitting,10,12.50`,
      `D-2,APEX,${today},Storage,0,30.00`,
    );
    const check = await checkDocImport(w.owner, { stream: 'invoices', fileName: 'drafts.csv', text });
    expect(check.counts).toMatchObject({ create: 1, error: 1 });
    expect((await failure(commitImport(w.owner, check.batchId, { skipBadRows: true })))?.message).toContain(
      'nothing was saved',
    );
    expect(await draftCount()).toBe(0);
  });

  it('brings in draft invoices once; the same file again is all unchanged', async () => {
    const text = csv(
      'Invoice ref,Customer,Issue date,Description,Quantity,Unit price',
      `D-1,HARB,${today},Kitting,10,12.50`,
      `D-1,HARB,${today},Labels,100,0.25`,
      `D-2,APEX,${today},Storage,2,30.00`,
    );
    const check = await checkDocImport(w.owner, { stream: 'invoices', fileName: 'drafts.csv', text });
    expect(check.counts).toMatchObject({ create: 3, error: 0 });
    await commitImport(w.owner, check.batchId, { skipBadRows: false });
    expect(await draftCount()).toBe(2);
    const [d1] = await w.org.query<{ total_cents: string }>(
      `select total_cents::text from ledger.invoices where org_id = $1 and source_ref = 'draft:d-1'`,
      [w.org.orgId],
    );
    expect(d1!.total_cents).toBe('15000');
    const again = await checkDocImport(w.owner, { stream: 'invoices', fileName: 'drafts.csv', text });
    expect(again.counts).toMatchObject({ create: 0, unchanged: 3, error: 0 });
  });

  it('reads its own export back as all unchanged', async () => {
    const exported = await exportBookFile(w.owner, 'invoices.csv');
    expect(exported.csv.split('\n')[0]).toContain('invoice_ref');
    const check = await checkDocImport(w.owner, {
      stream: 'invoices',
      fileName: exported.fileName,
      text: exported.csv,
    });
    expect(check.counts.create).toBe(0);
    expect(check.counts.error).toBe(0);
    expect(check.counts.unchanged).toBe(3);
  });

  it('brings in draft bills, card expenses and a payroll run, each once', async () => {
    const bills = csv(
      'Bill ref,Vendor,Vendor reference,Bill date,Due date,Account number,Description,Amount',
      `B-1,Ridgeway Polish Packaging,RP-501,${today},${today},5200,Boxes,312.40`,
      `B-1,Ridgeway Polish Packaging,RP-501,${today},${today},5200,Tape,20.00`,
    );
    const billCheck = await checkDocImport(w.owner, { stream: 'bills', fileName: 'bills.csv', text: bills });
    expect(billCheck.counts).toMatchObject({ create: 2, error: 0 });
    await commitImport(w.owner, billCheck.batchId, { skipBadRows: false });
    const [bill] = await w.org.query<{ total_cents: string; status: string }>(
      `select total_cents::text, status from ledger.bills where org_id = $1 and source = 'csv'`,
      [w.org.orgId],
    );
    expect(bill).toEqual({ total_cents: '33240', status: 'draft' });
    expect(
      (await checkDocImport(w.owner, { stream: 'bills', fileName: 'bills.csv', text: bills })).counts,
    ).toMatchObject({ create: 0, unchanged: 2 });

    // The export (F-206): the vendor's name today, and last the name frozen on the bill.
    await w.org.query(
      `update ledger.bills set vendor_name = 'Ridgeway Before The Rename' where org_id = $1 and source = 'csv'`,
      [w.org.orgId],
    );
    const exported = await exportBookFile(w.owner, 'bills.csv');
    const [head, ...lines] = exported.csv
      .replace(/^\ufeff/, '')
      .trimEnd()
      .split(/\r?\n/);
    expect(head).toBe(
      'bill_ref,vendor,vendor_ref,bill_date,due_date,account_number,description,amount,customer_code,vendor_at_approval',
    );
    const mine = lines.filter((line) => line.includes('RP-501'));
    expect(mine).toHaveLength(2);
    for (const line of mine) {
      expect(line).toContain(',Ridgeway Polish Packaging,RP-501,');
      expect(line).toMatch(/,Ridgeway Before The Rename$/);
    }
    // The import reads every column but the extra one, so the frozen name never stands in for the vendor.
    const columns = head!.split(',');
    expect(mapHeaders(columns, DOC_STREAM_DEFS.bills.columns).columns).toEqual([
      ...columns.slice(0, -1),
      null,
    ]);
    expect(
      (
        await checkDocImport(w.owner, {
          stream: 'bills',
          fileName: exported.fileName,
          text: [head, ...mine].join('\r\n'),
        })
      ).counts,
    ).toMatchObject({ create: 0, unchanged: 2, error: 0 });

    const expenses = csv(
      'Expense ref,Spent on,Kind,Merchant,Account number,Amount',
      `E-1,${today},Company card,Hardware store,5200,48.15`,
    );
    const expenseCheck = await checkDocImport(w.owner, {
      stream: 'expenses',
      fileName: 'expenses.csv',
      text: expenses,
    });
    expect(expenseCheck.counts).toMatchObject({ create: 1, error: 0 });
    await commitImport(w.owner, expenseCheck.batchId, { skipBadRows: false });
    expect(
      (await checkDocImport(w.owner, { stream: 'expenses', fileName: 'expenses.csv', text: expenses }))
        .counts,
    ).toMatchObject({ create: 0, unchanged: 1 });

    const payroll = csv(
      'Pay run ref,Pay date,Account number,Debit,Credit,Memo',
      `P-1,${today},5000,4200.00,,Floor wages`,
      `P-1,${today},6410,321.30,,Employer taxes`,
      `P-1,${today},1000,,4521.30,Net and taxes paid`,
    );
    const payrollCheck = await checkDocImport(w.owner, {
      stream: 'payroll_journal',
      fileName: 'payroll.csv',
      text: payroll,
    });
    expect(payrollCheck.counts).toMatchObject({ create: 3, error: 0 });
    await commitImport(w.owner, payrollCheck.batchId, { skipBadRows: false });
    expect(await balanceOf(w.owner, '5000', today)).toEqual({ debit: BigInt(420000), credit: BigInt(0) });
    expect(
      (await checkDocImport(w.owner, { stream: 'payroll_journal', fileName: 'payroll.csv', text: payroll }))
        .counts,
    ).toMatchObject({ create: 0, unchanged: 3 });
    const lopsided = await checkDocImport(w.owner, {
      stream: 'payroll_journal',
      fileName: 'payroll.csv',
      text: csv(
        'Pay run ref,Pay date,Account number,Debit,Credit',
        `P-2,${today},5000,100.00,`,
        `P-2,${today},1000,,99.00`,
      ),
    });
    expect(lopsided.counts).toMatchObject({ create: 0, error: 2 });
    expect((await trialBalance(w.owner, today)).balanced).toBe(true);
  });

  it('shows the payroll run in the general ledger and in cash out, to the cent', async () => {
    const ledger = await generalLedger(w.owner, { from: today, to: today, account: null });
    const checking = ledger.accounts.find((account) => account.number === '1000')!;
    expect(checking.openingCents).toBe('0');
    expect(checking.lines.map((line) => [line.debitCents, line.creditCents, line.balanceCents])).toEqual([
      ['0', '452130', '-452130'],
    ]);
    expect(checking.closingCents).toBe('-452130');
    await ensureBankAccounts(db, w.owner);
    const cash = await cashInOut(w.owner, { from: today, to: today });
    expect(cash.inCents).toBe('0');
    expect(cash.outCents).toBe(OUT_TODAY);
    expect(cash.weeks).toHaveLength(1);
  });

  it('zips every list and book the person may see', async () => {
    const all = await exportEverything(w.owner);
    expect(all.files).toEqual(
      expect.arrayContaining(['invoices.csv', 'customers.csv', 'journal.csv', 'audit_log.csv']),
    );
    const bytes = new Uint8Array(await new Response(all.body).arrayBuffer());
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true)).toBe(0x04034b50);
  });
});

describe.skipIf(!ready)('sample data (11)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('ledger-polish-sample');
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  it('loads a small balanced set and clears it, leaving the books exactly as they were', async () => {
    const before = await trialBalance(w.owner, today);
    const loaded = await loadSample(w.owner);
    expect(loaded).toMatchObject({ invoices: 6, bills: 4, payments: 1 });
    expect(loaded.loadedAt).not.toBeNull();
    const during = await trialBalance(w.owner, today);
    expect(during.balanced).toBe(true);
    expect(BigInt(during.totalDebitCents)).toBeGreaterThan(BigInt(before.totalDebitCents));
    expect((await failure(loadSample(w.owner)))?.code).toBe('CONFLICT');

    const cleared = await clearSample(w.owner);
    expect(cleared.removed).toBeGreaterThan(0);
    const after = await trialBalance(w.owner, today);
    expect(after.totalDebitCents).toBe(before.totalDebitCents);
    expect(after.balanced).toBe(true);
    const state = await sampleState(w.owner);
    expect(state).toMatchObject({ loadedAt: null, invoices: 0, bills: 0, payments: 0 });
    const [left] = await w.org.query<{ n: string }>(
      `select count(*)::text as n from ledger.invoices where org_id = $1 and is_sample`,
      [w.org.orgId],
    );
    expect(left!.n).toBe('0');
    const [totals] = await w.org.query<{ gap: string }>(
      `select coalesce(sum(debit_cents) - sum(credit_cents), 0)::text as gap from ledger.account_month_totals where org_id = $1`,
      [w.org.orgId],
    );
    expect(totals!.gap).toBe('0');
  });

  it('loads again after a clear', async () => {
    expect((await loadSample(w.owner)).invoices).toBe(6);
    await clearSample(w.owner);
  });
});

describe.skipIf(!ready)('Settings, General (6)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('ledger-polish-general');
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  it('saves the invoice header, refuses a stale save and a made up zone, and logs the change', async () => {
    const start = await getGeneralSettings(w.owner);
    const input = {
      companyName: '  Polish Fulfillment LLC ',
      address: { line1: '12 Dock St', city: 'Dayton', region: 'OH', postalCode: '45402', country: 'US' },
      remitText: 'Pay by check to the address above.',
      timezone: 'America/Chicago',
      workingDays: [5, 1, 2, 3, 4, 1],
      pdfFooterEnabled: false,
    };
    await saveGeneralSettings(w.owner, input, start.version);
    const saved = await getGeneralSettings(w.owner);
    expect(saved).toMatchObject({
      companyName: 'Polish Fulfillment LLC',
      timezone: 'America/Chicago',
      workingDays: [1, 2, 3, 4, 5],
      pdfFooterEnabled: false,
      remitText: 'Pay by check to the address above.',
    });
    expect(saved.address?.city).toBe('Dayton');
    expect(saved.version).toBe(start.version + 1);
    expect((await failure(saveGeneralSettings(w.owner, input, start.version)))?.code).toBe('CONFLICT');
    expect(
      (await failure(saveGeneralSettings(w.owner, { ...input, timezone: 'Mars/Olympus' }, saved.version)))
        ?.code,
    ).toBe('VALIDATION');
    expect(
      (await failure(saveGeneralSettings(w.owner, { ...input, workingDays: [] }, saved.version)))?.code,
    ).toBe('VALIDATION');
    // The log reads days in the workspace's own zone, which this save just set; a UTC today misses it between 6 pm and midnight in Chicago.
    const day = todayInZone(saved.timezone);
    const page = await auditLog(w.owner, { area: 'settings', from: day, to: day });
    expect(page.rows.some((row) => row.verb === 'settings.changed')).toBe(true);
  });

  it('lets only people who manage settings save', async () => {
    const viewer = await w.org.member('member', 'Polish Viewer');
    await w.org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      w.org.orgId,
      viewer.userId,
      'viewer',
    ]);
    const now = await getGeneralSettings(w.owner);
    expect(
      (
        await failure(
          saveGeneralSettings(
            viewer,
            {
              companyName: 'Nope',
              address: null,
              remitText: null,
              timezone: 'UTC',
              workingDays: [1],
              pdfFooterEnabled: true,
            },
            now.version,
          ),
        )
      )?.code,
    ).toBe('FORBIDDEN');
  });
});
