/**
 * F-212 against the local database: a role with `money:read` and without `ap:read` (only a custom role can
 * be one) reads the same amounts and totals as the owner, with no bill, vendor, expense or payment out behind
 * them (docs/ledger/SPEC.md 3.3). Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { projectLedgerAccess, NO_ACCESS, type LedgerAccess } from '@kitstak/ledger-bridge';
import { LEDGER_PERMISSION } from '@kitstak/ledger-bridge/rights';
import { dbGuardStatus } from '@/server/db/system';
import { monthEnd } from '@/lib/calc/accrual';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import type { LedgerRight } from '@/lib/permissions';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

let custom: { userId: string; access: LedgerAccess } | null = null;
vi.mock('./access', async (original) => {
  const real = await original<typeof import('./access')>();
  const { ledgerAllows } = await import('@kitstak/ledger-bridge/authorize');
  const { forbidden } = await import('@/server/errors');
  const ledgerAccessFor = async (ctx: DomainContext) =>
    custom?.userId === ctx.userId ? custom.access : real.ledgerAccessFor(ctx);
  return {
    ...real,
    ledgerAccessFor,
    requireRight: async (ctx: DomainContext, ...rights: LedgerRight[]) => {
      const access = await ledgerAccessFor(ctx);
      if (!ledgerAllows(ctx, access.assignments, ...rights)) throw forbidden('Not in this role.');
      return access;
    },
  };
});

const { createVendor } = await import('./vendors');
const { createBill } = await import('./bills');
const { approveBill } = await import('./bill-approval');
const { recordBillPayment } = await import('./bill-payments');
const { createExpense } = await import('./expenses');
const { approveExpense } = await import('./expense-approval');
const { ensureLedgerSetup } = await import('./setup');
const { getJournalEntry, listJournal, postManualEntry } = await import('./journal');
const { auditLog, auditLogCsv, generalLedger, generalLedgerCsv } = await import('./report-reads');
const { exportBookFile } = await import('./doc-exports');
const { closeMonth, closeMonthView } = await import('./close');
const { apAgingReport } = await import('./payables-reads');
const { overheadReport } = await import('./overhead-report');
const { bankAccountView, bankOverview, lineOptions, reconcileView } = await import('./bank-reads');
const { saveBankRule } = await import('./bank-settings');
const { importStatement } = await import('./bank-import');
const { confirmMatch } = await import('./bank-match');
const { checkSetupImport, discardSetupImport, getImportBatch, importErrorReport, listImportBatches } =
  await import('./setup-import');
const { checkDocImport, commitImport } = await import('./doc-import');
const { findRecord } = await import('./records');
const { accountingPage } = await import('./sync-reads');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number) => BigInt(n);
const VENDOR = 'Quillfeather Supply';
const STORE = 'Marrowgate Hardware';
const MEMO = 'Zinnia order';
/** Last month: ended, so its close checklist lists what is left. */
const MONTH = addMonths(todayInZone('UTC').slice(0, 7), -1);
const DAY = `${MONTH}-10`;
const END = monthEnd(MONTH);
const range = { from: `${MONTH}-01`, to: END };

describe.skipIf(!ready)('the books without the payables right (F-212)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let reader: DomainContext;
  let bankId: string;
  const numbers: string[] = [];

  /** Fails on any vendor, store, memo or document number of a payable. */
  const clean = (value: unknown) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of [VENDOR, STORE, MEMO, ...numbers]) expect(text).not.toContain(secret);
  };
  const names = (value: unknown, ...secrets: string[]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) expect(text).toContain(secret);
  };

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-payables');
    owner = await org.member('owner', 'Books Owner');
    reader = await org.member('member', 'Money Reader');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    custom = {
      userId: reader.userId,
      access: projectLedgerAccess(NO_ACCESS, [
        {
          app: 'ledger',
          role: 'custom:money',
          permissions: [
            LEDGER_PERMISSION['money:read'],
            LEDGER_PERMISSION['export:run'],
            LEDGER_PERMISSION['bank:reconcile'],
          ],
        },
      ]),
    };
    const accounts = new Map(
      (
        await org.query<{ id: string; number: string }>(
          'select id, number from ledger.accounts where org_id = $1',
          [org.orgId],
        )
      ).map((row) => [row.number, row.id]),
    );
    const cost = accounts.get('5200')!;
    const checking = accounts.get('1000')!;
    const vendorId = await createVendor(owner, {
      name: VENDOR,
      kinds: ['supplier'],
      email: null,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: cost,
      tracks1099: false,
      w9OnFile: false,
    });
    const bill = (cents: number) => ({
      kind: 'bill' as const,
      vendorId,
      vendorRef: null,
      billDate: DAY,
      dueDate: null,
      termsId: null,
      memo: MEMO,
      lines: [{ description: MEMO, accountId: cost, quantity: null, unitPrice: null, amountCents: B(cents) }],
    });
    const paid = await createBill(owner, bill(40000), { submit: { approverId: owner.userId } });
    await approveBill(owner, paid.id);
    await recordBillPayment(owner, {
      vendorId,
      paidOn: DAY,
      accountId: checking,
      method: 'check',
      reference: null,
      memo: MEMO,
      applications: [{ billId: paid.id, amountCents: B(10000) }],
    });
    await recordBillPayment(owner, {
      vendorId,
      paidOn: DAY,
      accountId: checking,
      method: 'check',
      reference: null,
      memo: MEMO,
      applications: [{ billId: paid.id, amountCents: B(5000) }],
    });
    await createBill(owner, bill(7000), {});
    const expense = (cents: number) => ({
      kind: 'reimbursement' as const,
      spentOn: DAY,
      merchant: STORE,
      paidFromAccountId: null,
      amountCents: B(cents),
      memo: MEMO,
      lines: [{ accountId: cost, amountCents: B(cents) }],
    });
    const spent = await createExpense(owner, expense(1500), { submit: { approverId: owner.userId } });
    await approveExpense(owner, spent.id);
    await createExpense(owner, expense(1700), { submit: { approverId: owner.userId } });
    await postManualEntry(owner, {
      date: DAY,
      memo: 'Open to all readers',
      lines: [
        { accountId: cost, debitCents: B(900), creditCents: B(0), memo: null },
        { accountId: checking, debitCents: B(0), creditCents: B(900), memo: null },
      ],
    });
    for (const table of ['bills', 'bill_payments', 'expenses'])
      for (const row of await org.query<{ number: string | null }>(
        `select number from ledger.${table} where org_id = $1 order by number`,
        [org.orgId],
      ))
        if (row.number) numbers.push(row.number);

    bankId = (await bankOverview(owner)).accounts.find((row) => row.accountId === checking)!.id;
    await saveBankRule(owner, null, {
      bankAccountId: null,
      contains: 'CARD FEE',
      accountId: null,
      vendorId,
      memo: null,
      active: true,
    });
    await importStatement(owner, {
      bankAccountId: bankId,
      fileName: 'statement.csv',
      text: `Date,Description,Amount\n${DAY},CHECK ONE,-100.00\n${DAY},CHECK TWO,-50.00\n${DAY},CARD FEE,-3.21\n`,
    });
    const view = await bankAccountView(owner, bankId, { view: 'to_match' });
    const first = view.lines.find((line) => line.description === 'CHECK ONE')!;
    const choice = first.best!.choice;
    if (choice.kind !== 'records') throw new Error('The bill payment is the one suggestion.');
    await confirmMatch(owner, first.id, choice);
  }, 60_000);

  afterAll(async () => {
    custom = null;
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('refuses the payables reports themselves', async () => {
    expect(numbers.length).toBeGreaterThan(3);
    await expect(apAgingReport(reader, END)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('keeps the journal amounts and drops the document behind a payable', async () => {
    const [all, seen] = [await listJournal(owner, range), await listJournal(reader, range)];
    names(all, numbers[0]!);
    clean(seen);
    expect(seen.map((row) => [row.id, row.totalCents])).toEqual(all.map((row) => [row.id, row.totalCents]));
    expect(seen.find((row) => row.sourceType === 'manual')?.memo).toBe('Open to all readers');
    for (const row of all) {
      const [full, plain] = [
        await getJournalEntry(owner, row.number),
        await getJournalEntry(reader, row.number),
      ];
      clean(plain);
      expect(plain!.lines.map((line) => [line.accountId, line.debitCents, line.creditCents])).toEqual(
        full!.lines.map((line) => [line.accountId, line.debitCents, line.creditCents]),
      );
      if (row.sourceType !== 'manual')
        expect(plain).toMatchObject({ sourceId: null, sourceLabel: null, memo: null });
    }
  });

  it('keeps the general ledger balances and drops vendors, on the page and in the files', async () => {
    const [all, seen] = [await generalLedger(owner, range), await generalLedger(reader, range)];
    names(all, VENDOR);
    clean(seen);
    expect(seen.accounts.map((row) => [row.accountId, row.closingCents, row.lines.length])).toEqual(
      all.accounts.map((row) => [row.accountId, row.closingCents, row.lines.length]),
    );
    names((await generalLedgerCsv(owner, range)).csv, VENDOR);
    clean((await generalLedgerCsv(reader, range)).csv);
    names((await exportBookFile(owner, 'journal.csv')).csv, VENDOR);
    clean((await exportBookFile(reader, 'journal.csv')).csv);
  });

  it('leaves bills, vendors, expenses and payments out of the audit log', async () => {
    const [all, seen] = [await auditLog(owner, {}), await auditLog(reader, {})];
    const kinds = new Set(all.rows.map((row) => row.entityType));
    for (const kind of ['bill', 'bill_payment', 'vendor', 'expense']) expect(kinds).toContain(kind);
    clean(seen);
    const left = all.rows.filter(
      (row) => !['bill', 'bill_payment', 'vendor', 'expense'].includes(row.entityType),
    );
    expect(left.length).toBeGreaterThan(0);
    const mine = new Set(seen.rows.map((row) => row.id));
    expect(left.filter((row) => !mine.has(row.id))).toEqual([]);
    expect(
      seen.rows.filter((row) => ['bill', 'bill_payment', 'vendor', 'expense'].includes(row.entityType)),
    ).toEqual([]);
    clean((await auditLogCsv(reader, {})).csv);
  });

  it('counts what is left to close without naming it', async () => {
    const [all, seen] = [await closeMonthView(owner, MONTH), await closeMonthView(reader, MONTH)];
    names(all.steps, VENDOR, STORE);
    clean(seen);
    expect(seen.steps.map((step) => [step.key, step.status, step.summary])).toEqual(
      all.steps.map((step) => [step.key, step.status, step.summary]),
    );
  });

  it('keeps the totals of a closed month and drops its vendor rows', async () => {
    const apAging = await apAgingReport(owner, END);
    names(apAging, VENDOR);
    await org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at, closed_by, snapshot)
       values ($1, $2::date, 'closed', now(), $3, $4::jsonb)
       on conflict (org_id, period_month) do update set status = 'closed', closed_at = now(), closed_by = excluded.closed_by, snapshot = excluded.snapshot`,
      [org.orgId, `${MONTH}-01`, owner.userId, JSON.stringify({ apAging })],
    );
    try {
      names((await closeMonthView(owner, MONTH)).snapshot, VENDOR);
      const seen = (await closeMonthView(reader, MONTH)).snapshot!;
      clean(seen);
      expect(seen.apAging).toEqual({ ...apAging, vendors: [] });
    } finally {
      await org.query(
        `update ledger.periods set status = 'open', closed_at = null, closed_by = null, snapshot = null where org_id = $1`,
        [org.orgId],
      );
    }
  });

  it('lets a role with only the close right close a month (F-220)', async () => {
    const before = custom;
    custom = {
      userId: reader.userId,
      access: projectLedgerAccess(NO_ACCESS, [
        { app: 'ledger', role: 'custom:close', permissions: [LEDGER_PERMISSION['period:close']] },
      ]),
    };
    try {
      // The month still has steps to do, which is the answer the owner gets too.
      const refused = await closeMonth(owner, MONTH).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'CONFLICT' });
      await expect(closeMonth(reader, MONTH)).rejects.toMatchObject({
        code: 'CONFLICT',
        message: (refused as Error).message,
      });
      await expect(apAgingReport(reader, END)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      custom = before;
    }
  });

  it('keeps the payables files of others out of the import pages (F-219)', async () => {
    const bring = async (ctx: DomainContext, stream: 'vendors' | 'items', text: string) =>
      (await checkSetupImport(ctx, { stream, fileName: `${stream}.csv`, text })).batchId;
    const vendors = await bring(owner, 'vendors', `Vendor,Kinds\n${VENDOR} West,spaceship\n`);
    const items = await bring(
      owner,
      'items',
      'item_code,name,default_price,account_number\nKIT,Kit assembly,2.75,4000\n',
    );
    const bills = (
      await checkDocImport(owner, {
        stream: 'bills',
        fileName: 'bills.csv',
        text: `bill_ref,vendor_name,bill_date,description,amount,account_number\nB-1,${VENDOR},2026-01-05,Tape,10.00,5000\n`,
      })
    ).batchId;
    const before = custom;
    custom = {
      userId: reader.userId,
      access: projectLedgerAccess(NO_ACCESS, [
        {
          app: 'ledger',
          role: 'custom:import',
          permissions: [LEDGER_PERMISSION['import:run'], LEDGER_PERMISSION['bill:enter']],
        },
      ]),
    };
    try {
      names((await importErrorReport(owner, vendors)).csv, VENDOR);
      await expect(getImportBatch(reader, vendors)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(importErrorReport(reader, vendors)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const own = await bring(reader, 'vendors', 'Vendor,Kinds\nMy Own Vendor,carrier\n');
      expect((await getImportBatch(reader, own)).rows).toHaveLength(1);
      const listed = (await listImportBatches(reader)).map((batch) => batch.id);
      expect(listed).toContain(own);
      expect(listed).toContain(items);
      expect(listed).not.toContain(vendors);
      // The address, the import button and the discard button follow the same rule (F-264).
      const gone = { code: 'NOT_FOUND' };
      expect(await findRecord(reader, 'import', vendors)).toBeNull();
      expect(await findRecord(reader, 'import', own)).toMatchObject({ label: 'vendors.csv' });
      expect(await findRecord(reader, 'import', items)).toMatchObject({ label: 'items.csv' });
      await expect(discardSetupImport(reader, vendors)).rejects.toMatchObject(gone);
      await expect(commitImport(reader, vendors, { skipBadRows: true })).rejects.toMatchObject(gone);
      await expect(commitImport(reader, bills, { skipBadRows: true })).rejects.toMatchObject(gone);
      expect(await findRecord(owner, 'import', vendors)).toMatchObject({ status: 'checked' });
      expect(await findRecord(owner, 'import', bills)).toMatchObject({ status: 'checked' });
      await discardSetupImport(reader, own);
      expect(await findRecord(reader, 'import', own)).toBeNull();
    } finally {
      custom = before;
    }
  });

  it('leaves the payables files out of the audit log (F-264)', async () => {
    const files = (page: Awaited<ReturnType<typeof auditLog>>) =>
      new Set(page.rows.filter((row) => row.entityType === 'import_batch').map((row) => row.entityId));
    const [all, seen] = [files(await auditLog(owner, {})), files(await auditLog(reader, {}))];
    const kept = await org.query<{ id: string }>(
      `select id from ledger.import_batches where org_id = $1 and stream = 'items'`,
      [org.orgId],
    );
    expect(kept.length).toBeGreaterThan(0);
    expect([...seen].sort()).toEqual(kept.map((row) => row.id).sort());
    expect(all.size).toBeGreaterThan(seen.size);
  });

  it('shows bank lines with the kind of record, not the vendor', async () => {
    const [all, seen] = [
      await bankAccountView(owner, bankId, { view: 'all' }),
      await bankAccountView(reader, bankId, { view: 'all' }),
    ];
    names(all, VENDOR);
    clean(seen);
    expect(seen.options.vendors).toEqual([]);
    expect(seen.rules[0]).toMatchObject({ vendorId: all.rules[0]!.vendorId, vendorName: 'A vendor' });
    const by = (view: typeof seen, text: string) => view.lines.find((line) => line.description === text)!;
    expect(by(seen, 'CHECK ONE').matches).toEqual([
      { type: 'bill_payment', label: 'Bill payment', amountCents: '-10000', href: null },
    ]);
    expect(by(seen, 'CHECK TWO').best?.title).toBe('Bill payment');
    const lineId = by(all, 'CHECK TWO').id;
    names(await lineOptions(owner, lineId), VENDOR);
    clean(await lineOptions(reader, lineId));
    const typed = { endDate: END, endBalanceCents: B(0) };
    clean(await reconcileView(reader, bankId, typed));
  });

  it('does not name a payment that is already matched', async () => {
    const view = await bankAccountView(owner, bankId, { view: 'all' });
    const lineId = view.lines.find((line) => line.description === 'CARD FEE')!.id;
    const [used] = await org.query<{ id: string }>(
      `select entity_id as id from ledger.bank_matches where org_id = $1 and removed_at is null`,
      [org.orgId],
    );
    const choice = { kind: 'records' as const, items: [{ type: 'bill_payment' as const, id: used!.id }] };
    await expect(confirmMatch(owner, lineId, choice)).rejects.toThrow(VENDOR);
    await expect(confirmMatch(reader, lineId, choice)).rejects.toThrow(
      /^Bill payment is already matched to another bank line\.$/,
    );
  });

  it('keeps the accounting tool counts and leaves out its payables rows', async () => {
    const [bill] = await org.query<{ id: string }>(
      `select id from ledger.bills where org_id = $1 and number is not null limit 1`,
      [org.orgId],
    );
    const other = crypto.randomUUID();
    for (const [type, id, label] of [
      ['bill', bill!.id, numbers[0]!],
      ['invoice', other, 'INV-SHOWN'],
    ] as const) {
      await org.query(
        `insert into ledger.sync_objects (org_id, provider, local_type, local_id, label, doc_date, status, last_pushed_at, stopped_at, stop_note)
         values ($1, 'qbo', $2, $3, $4, $5::date, 'synced', now(), now(), 'Kept')`,
        [org.orgId, type, id, label, DAY],
      );
      await org.query(
        `insert into ledger.sync_queue (org_id, provider, local_type, local_id, op, doc_date, attempts, parked_at, last_error)
         values ($1, 'qbo', $2, $3, 'upsert', $4::date, 5, now(), $5)`,
        [org.orgId, type, id, DAY, `${label} was refused`],
      );
    }
    for (const [type, label] of [
      ['Bill', `77 ${VENDOR}`],
      ['Purchase', STORE],
      ['Invoice', 'INV-MADE'],
    ])
      await org.query(
        `insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, label)
         values ($1, 'qbo', $2, $3, 'made_in_remote', '{}'::jsonb, $4)`,
        [org.orgId, type, crypto.randomUUID(), label],
      );
    await org.query(
      `insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, label, local_type, local_id)
       values ($1, 'qbo', 'Bill', '78', 'changed_in_remote', '{}'::jsonb, $2, 'bill', $3)`,
      [org.orgId, numbers[0], bill!.id],
    );
    const [all, seen] = [await accountingPage(owner), await accountingPage(reader)];
    names(all, VENDOR, STORE, numbers[0]!);
    expect(all.conflicts).toHaveLength(1);
    clean(seen);
    expect(seen.counts).toEqual(all.counts);
    expect(seen.conflicts).toEqual([]);
    expect(seen.made.map((row) => row.label)).toEqual(['INV-MADE']);
    for (const rows of [seen.problems, seen.sent, seen.stopped])
      expect(rows.map((row) => row.label)).toEqual(['INV-SHOWN']);
  });

  it('keeps the overhead figures and drops the recurring bills', async () => {
    const [all, seen] = [await overheadReport(owner, {}), await overheadReport(reader, {})];
    expect(all.recurring).toEqual([]);
    expect(seen).toEqual({ ...all, recurring: null });
  });
});
