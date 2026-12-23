/**
 * Phase 6 on the real database (docs/ledger/SPEC.md 13, "6. Bank import and matching"), as the
 * plain role with the guard on. Throwaway orgs; the org cascade removes them at the end.
 *
 * Proves the definition of done:
 *   - the same file twice adds nothing (CSV without bank ids, and OFX with them);
 *   - a reconciliation finishes only at a $0.00 difference (domain and the database CHECK);
 *   - no match is ever confirmed without a person: the database refuses a match row with no
 *     `confirmed_by` (KL008), a system context is refused by the domain, and a line can never read
 *     matched with no live match (KL009).
 * And the rest of 4.9: suggestions per rule, confirm a recorded deposit, a payment straight to the
 * bank, a set of waiting payments that becomes a deposit (with the fee gap), a transfer from two
 * equal and opposite lines, create from a line (customer payment, other spending), not ours with a
 * note, undo, one record on one line, lines locked by a finished reconciliation, reopen by an
 * admin, the 4.4 worked example (800000 to undeposited funds, deposited, matched).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { recordPayment } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import { checkStatement, importStatement } from '@/server/domain/bank-import';
import { confirmMatch, createFromLine, markNotOurs, undoLine } from '@/server/domain/bank-match';
import {
  bankAccountView,
  bankOverview,
  lineOptions,
  reconcileView,
  unmatchedCount,
  unmatchedLines,
} from '@/server/domain/bank-reads';
import {
  addBankAccount,
  deleteBankRule,
  saveBankAccountDetails,
  saveBankRule,
} from '@/server/domain/bank-settings';
import { reopenReconciliation, saveReconciliation } from '@/server/domain/reconciliations';
import { recordTransfer, voidTransfer } from '@/server/domain/transfers';
import { isDomainError } from '@/server/errors';
import { writeOfx } from '@/lib/ofx';
import type { LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);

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
  roles: Record<'bookkeeper' | 'viewer' | 'admin', DomainContext>;
  account: Record<string, string>;
  checking: string;
  card: string;
  customer: (code: string) => Promise<string>;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Bank Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const roles = {} as World['roles'];
  for (const [key, role] of [
    ['bookkeeper', 'bookkeeper'],
    ['viewer', 'viewer'],
    ['admin', 'admin'],
  ] as [keyof World['roles'], LedgerRole][]) {
    const ctx = await org.member('member', `Bank ${key}`);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      ctx.userId,
      role,
    ]);
    roles[key] = ctx;
  }
  const account: Record<string, string> = {};
  for (const row of await org.query<{ id: string; number: string }>(
    `select id, number from ledger.accounts where org_id = $1`,
    [org.orgId],
  ))
    account[row.number] = row.id;
  const overview = await bankOverview(owner);
  const checking = overview.accounts.find((row) => row.number === '1000')!.id;
  const card = overview.accounts.find((row) => row.number === '2100')!.id;
  const base = {
    phone: null,
    billingContactName: 'Ana Ruiz',
    billingAddress: null,
    termsId: null,
    defaultTaxRateId: null,
    taxExempt: false,
    exemptionNote: null,
    remindersEnabled: true,
    notes: null,
  };
  const customer = (code: string) =>
    createCustomer(owner, {
      ...base,
      code,
      name: `Customer ${code}`,
      billingEmails: [`ap@${code.toLowerCase()}.example`],
    });
  return { org, owner, roles, account, checking, card, customer };
}

const csv = (rows: readonly [string, string, string][], balance?: string) =>
  `Date,Description,Amount${balance ? ',Balance' : ''}\n${rows.map(([date, description, amount], index) => `${date},${description},${amount}${balance ? `,${index === rows.length - 1 ? balance : ''}` : ''}`).join('\n')}\n`;

async function lineId(w: World, bankAccountId: string, description: string): Promise<string> {
  const [row] = await w.org.query<{ id: string }>(
    `select id from ledger.bank_lines where org_id = $1 and bank_account_id = $2 and description = $3 order by posted_on limit 1`,
    [w.org.orgId, bankAccountId, description],
  );
  return row!.id;
}

describe.skipIf(!ready)('bank import and matching on the database', () => {
  let w: World;

  beforeAll(async () => {
    w = await makeWorld('bank');
  }, 120_000);

  afterAll(async () => {
    await w?.org.destroy();
  }, 120_000);

  it('makes a bank account row for each bank and card account of the chart', async () => {
    const overview = await bankOverview(w.owner);
    expect(overview.accounts.map((row) => [row.number, row.kind])).toEqual([
      ['1000', 'bank'],
      ['2100', 'card'],
    ]);
  });

  it('adds nothing when the same CSV comes in twice', async () => {
    const file = csv([
      ['2026-11-02', 'MONTHLY SERVICE FEE', '-25.00'],
      ['2026-11-02', 'MONTHLY SERVICE FEE', '-25.00'],
      ['2026-11-03', 'ODD LINE', '-4.20'],
    ]);
    const check = await checkStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'nov.csv',
      text: file,
    });
    expect(check).toMatchObject({ lineCount: 3, newCount: 3, duplicateCount: 0, moneyOutCents: '5420' });
    const first = await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'nov.csv',
      text: file,
    });
    expect(first).toMatchObject({ newCount: 3, duplicateCount: 0 });
    const again = await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'nov.csv',
      text: file,
    });
    expect(again).toMatchObject({ newCount: 0, duplicateCount: 3 });
    const [count] = await w.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.bank_lines where org_id = $1`,
      [w.org.orgId],
    );
    expect(count!.n).toBe(3);
    const imports = await w.org.query<{ new_count: number }>(
      `select new_count from ledger.bank_imports where org_id = $1 order by created_at`,
      [w.org.orgId],
    );
    expect(imports.map((row) => row.new_count)).toEqual([3, 0]);
  });

  it('adds nothing when the same OFX comes in twice, and keeps the ending balance', async () => {
    const ofx = writeOfx({
      kind: 'card',
      accountId: '4111000000004417',
      currency: 'USD',
      start: '2026-11-01',
      end: '2026-11-30',
      endBalanceCents: B(-6418),
      lines: [{ postedOn: '2026-11-21', amountCents: B(-6418), name: 'AMZN MKTP US', fitid: 'CARD-1' }],
    });
    expect(
      await importStatement(w.roles.bookkeeper, { bankAccountId: w.card, fileName: 'card.ofx', text: ofx }),
    ).toMatchObject({ newCount: 1, endBalanceCents: '-6418', endDate: '2026-11-30' });
    expect(
      await importStatement(w.roles.bookkeeper, { bankAccountId: w.card, fileName: 'card.qfx', text: ofx }),
    ).toMatchObject({ newCount: 0, duplicateCount: 1 });
  });

  it('keeps a statement whose long file name is cut at an emoji (F-174)', async () => {
    const saved = await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.card,
      fileName: `${'a'.repeat(199)}\u{1F600}.csv`,
      text: csv([['2026-11-04', 'LONG FILE NAME', '-1.00']]),
    });
    expect(saved).toMatchObject({ newCount: 1 });
    const logged = await w.org.query<{ file: string }>(
      `select after->>'file' as file from ledger.activity where org_id = $1 and after->>'file' like 'aaa%'`,
      [w.org.orgId],
    );
    expect(logged).toEqual([{ file: 'a'.repeat(199) }]);
  });

  it('refuses a statement in another currency and a person without the right', async () => {
    const eur = writeOfx({
      kind: 'bank',
      accountId: '1',
      currency: 'EUR',
      start: '2026-11-01',
      end: '2026-11-30',
      endBalanceCents: B(0),
      lines: [{ postedOn: '2026-11-02', amountCents: B(100), name: 'X', fitid: 'E1' }],
    });
    expect(
      await failure(
        importStatement(w.roles.bookkeeper, { bankAccountId: w.checking, fileName: 'eur.ofx', text: eur }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(
      await failure(
        importStatement(w.roles.viewer, {
          bankAccountId: w.checking,
          fileName: 'nov.csv',
          text: csv([['2026-11-05', 'X', '1.00']]),
        }),
      ),
    ).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('matches the 4.4 example: 800000 to undeposited funds, deposited, found and confirmed', async () => {
    const harbor = await w.customer('HRB');
    const payment = await recordPayment(w.roles.bookkeeper, {
      customerId: harbor,
      receivedOn: '2026-11-10',
      method: 'check',
      reference: '10482',
      amountCents: B(800000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const deposit = await makeDeposit(w.roles.bookkeeper, {
      paymentIds: [payment.id],
      depositedOn: '2026-11-11',
      bankAccountId: w.account['1000']!,
      feeCents: B(0),
      feeAccountId: null,
      memo: null,
    });
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'dep.csv',
      text: csv([['2026-11-12', 'BRANCH DEPOSIT', '8000.00']]),
    });
    const view = await bankAccountView(w.roles.bookkeeper, w.checking, { view: 'to_match' });
    const line = view.lines.find((row) => row.description === 'BRANCH DEPOSIT')!;
    expect(line.best).toMatchObject({
      kind: 'record',
      choice: { kind: 'records', items: [{ type: 'deposit', id: deposit }] },
      strong: true,
    });
    // Ledger only suggested: the line still waits until a person confirms it.
    expect(
      (
        await w.org.query<{ status: string }>(`select status from ledger.bank_lines where id = $1`, [line.id])
      )[0]!.status,
    ).toBe('unmatched');
    await confirmMatch(w.roles.bookkeeper, line.id, {
      kind: 'records',
      items: [{ type: 'deposit', id: deposit }],
    });
    const [row] = await w.org.query<{
      status: string;
      decided_by: string;
      confirmed_by: string;
      amount: string;
    }>(
      `select l.status, l.decided_by, m.confirmed_by, m.amount_cents::text as amount from ledger.bank_lines l join ledger.bank_matches m on m.bank_line_id = l.id and m.removed_at is null where l.id = $1`,
      [line.id],
    );
    expect(row).toEqual({
      status: 'matched',
      decided_by: w.roles.bookkeeper.userId,
      confirmed_by: w.roles.bookkeeper.userId,
      amount: '800000',
    });
    // One record on one line: the same deposit cannot be matched again.
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'dup.csv',
      text: csv([['2026-11-13', 'DEPOSIT AGAIN', '8000.00']]),
    });
    const again = await lineId(w, w.checking, 'DEPOSIT AGAIN');
    expect(
      await failure(
        confirmMatch(w.roles.bookkeeper, again, {
          kind: 'records',
          items: [{ type: 'deposit', id: deposit }],
        }),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
    await markNotOurs(w.roles.bookkeeper, again, 'Bank posted it twice, reversed the next day');
  });

  it('never confirms a match without a person', async () => {
    const apex = await w.customer('APX');
    const payment = await recordPayment(w.roles.bookkeeper, {
      customerId: apex,
      receivedOn: '2026-11-14',
      method: 'ach',
      reference: 'APX-1',
      amountCents: B(610800),
      depositToAccountId: w.account['1000']!,
      memo: null,
      applications: [],
    });
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'ach.csv',
      text: csv([['2026-11-14', 'ACH CREDIT APEX', '6108.00']]),
    });
    const line = await lineId(w, w.checking, 'ACH CREDIT APEX');
    const system: DomainContext = { ...w.owner, actorKind: 'system' };
    expect(
      await failure(
        confirmMatch(system, line, { kind: 'records', items: [{ type: 'payment', id: payment.id }] }),
      ),
    ).toMatchObject({ code: 'FORBIDDEN' });
    // The database refuses a match row with nobody behind it, even when the amounts agree.
    await expect(
      w.org.query(
        `insert into ledger.bank_matches (org_id, bank_line_id, entity_type, entity_id, amount_cents, confirmed_by) values ($1, $2, 'payment', $3, 610800, null)`,
        [w.org.orgId, line, payment.id],
      ),
    ).rejects.toMatchObject({ code: 'KL008' });
    // And a line can never read matched with nothing behind it.
    await expect(
      w.org.query(`update ledger.bank_lines set status = 'matched' where id = $1`, [line]),
    ).rejects.toMatchObject({ code: 'KL009' });
    // Amounts that do not add up are refused.
    const other = await w.customer('OTH');
    const small = await recordPayment(w.roles.bookkeeper, {
      customerId: other,
      receivedOn: '2026-11-14',
      method: 'ach',
      reference: null,
      amountCents: B(100),
      depositToAccountId: w.account['1000']!,
      memo: null,
      applications: [],
    });
    expect(
      await failure(
        confirmMatch(w.roles.bookkeeper, line, {
          kind: 'records',
          items: [{ type: 'payment', id: small.id }],
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    await confirmMatch(w.roles.bookkeeper, line, {
      kind: 'records',
      items: [{ type: 'payment', id: payment.id }],
    });
    expect(await unmatchedCount(w.roles.viewer, true)).toBeGreaterThan(0);
  });

  it('makes a deposit from a set of waiting payments, with the gap as a fee', async () => {
    const blue = await w.customer('BLU');
    const volt = await w.customer('VLT');
    const a = await recordPayment(w.roles.bookkeeper, {
      customerId: blue,
      receivedOn: '2026-11-16',
      method: 'check',
      reference: '4471',
      amountCents: B(190350),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const b = await recordPayment(w.roles.bookkeeper, {
      customerId: volt,
      receivedOn: '2026-11-16',
      method: 'check',
      reference: '2290',
      amountCents: B(75000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const c = await recordPayment(w.roles.bookkeeper, {
      customerId: volt,
      receivedOn: '2026-11-18',
      method: 'card',
      reference: null,
      amountCents: B(60000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'set.csv',
      text: csv([
        ['2026-11-17', 'DEPOSIT', '2653.50'],
        ['2026-11-19', 'CARD SETTLEMENT', '582.30'],
      ]),
    });
    const setLine = await lineId(w, w.checking, 'DEPOSIT');
    const options = await lineOptions(w.roles.bookkeeper, setLine);
    const suggestion = options.suggestions.find((row) => row.kind === 'payments')!;
    expect(suggestion.choice).toMatchObject({ kind: 'payments' });
    expect(suggestion.choice.kind === 'payments' ? [...suggestion.choice.paymentIds].sort() : []).toEqual(
      [a.id, b.id].sort(),
    );
    await confirmMatch(w.roles.bookkeeper, setLine, { kind: 'payments', paymentIds: [a.id, b.id] });
    const [deposit] = await w.org.query<{ total: string; fee: string; line: string }>(
      `select total_cents::text as total, fee_cents::text as fee, bank_line_id as line from ledger.deposits where org_id = $1 and bank_line_id = $2`,
      [w.org.orgId, setLine],
    );
    expect(deposit).toEqual({ total: '265350', fee: '0', line: setLine });
    // A card settlement of 582.30 against a 600.00 payment: the 17.70 gap must be typed as the fee.
    const fee = await lineId(w, w.checking, 'CARD SETTLEMENT');
    expect(
      await failure(confirmMatch(w.roles.bookkeeper, fee, { kind: 'payments', paymentIds: [c.id] })),
    ).toMatchObject({ code: 'VALIDATION' });
    await confirmMatch(w.roles.bookkeeper, fee, { kind: 'payments', paymentIds: [c.id], feeCents: B(1770) });
    const [feeDeposit] = await w.org.query<{ total: string; fee: string; account: string }>(
      `select d.total_cents::text as total, d.fee_cents::text as fee, a.number as account from ledger.deposits d join ledger.accounts a on a.id = d.fee_account_id where d.bank_line_id = $1`,
      [fee],
    );
    expect(feeDeposit).toEqual({ total: '60000', fee: '1770', account: '6800' });
  });

  it('makes a transfer from two equal and opposite lines, and matches both', async () => {
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'xfer.csv',
      text: csv([['2026-11-25', 'PAYMENT TO CARD 4417', '-1500.00']]),
    });
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.card,
      fileName: 'xfer-card.csv',
      text: csv([['2026-11-26', 'PAYMENT THANK YOU', '1500.00']]),
    });
    const out = await lineId(w, w.checking, 'PAYMENT TO CARD 4417');
    const inn = await lineId(w, w.card, 'PAYMENT THANK YOU');
    const view = await bankAccountView(w.roles.bookkeeper, w.checking, { view: 'to_match' });
    expect(view.lines.find((row) => row.id === out)?.best).toMatchObject({
      kind: 'transfer_pair',
      choice: { kind: 'transfer_pair', otherLineId: inn },
    });
    await confirmMatch(w.roles.bookkeeper, out, { kind: 'transfer_pair', otherLineId: inn });
    const rows = await w.org.query<{ status: string }>(
      `select status from ledger.bank_lines where id = any($1::uuid[])`,
      [[out, inn]],
    );
    expect(rows.map((row) => row.status)).toEqual(['matched', 'matched']);
    const [transfer] = await w.org.query<{ amount: string; from: string; to: string }>(
      `select t.amount_cents::text as amount, fa.number as from, ta.number as to from ledger.transfers t join ledger.accounts fa on fa.id = t.from_account_id join ledger.accounts ta on ta.id = t.to_account_id where t.org_id = $1`,
      [w.org.orgId],
    );
    expect(transfer).toEqual({ amount: '150000', from: '1000', to: '2100' });
    const [id] = await w.org.query<{ id: string }>(`select id from ledger.transfers where org_id = $1`, [
      w.org.orgId,
    ]);
    expect(await failure(voidTransfer(w.roles.bookkeeper, id!.id, 'Wrong'))).toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('creates from a line: a customer payment, and other spending a rule fills in', async () => {
    const nova = await w.customer('NOV');
    await importStatement(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      fileName: 'create.csv',
      text: csv([
        ['2026-11-27', 'WIRE IN NOVAFORGE', '1234.00'],
        ['2026-11-28', 'OVERDRAFT SERVICE FEE', '-35.00'],
      ]),
    });
    const wire = await lineId(w, w.checking, 'WIRE IN NOVAFORGE');
    const made = await createFromLine(w.roles.bookkeeper, wire, {
      kind: 'customer_payment',
      customerId: nova,
    });
    expect(made.label).toMatch(/kept as their credit/);
    const [payment] = await w.org.query<{ amount: string; account: string }>(
      `select p.amount_cents::text as amount, a.number as account from ledger.payments p join ledger.accounts a on a.id = p.deposit_to_account_id join ledger.bank_matches m on m.entity_id = p.id where m.bank_line_id = $1`,
      [wire],
    );
    expect(payment).toEqual({ amount: '123400', account: '1000' });
    const rule = await saveBankRule(w.roles.bookkeeper, null, {
      bankAccountId: null,
      contains: 'service fee',
      accountId: w.account['6800']!,
      vendorId: null,
      memo: 'Bank fee',
      active: true,
    });
    const fee = await lineId(w, w.checking, 'OVERDRAFT SERVICE FEE');
    const view = await bankAccountView(w.roles.bookkeeper, w.checking, { view: 'to_match' });
    expect(view.lines.find((row) => row.id === fee)?.rule).toMatchObject({
      id: rule,
      accountId: w.account['6800'],
    });
    await createFromLine(w.roles.bookkeeper, fee, {
      kind: 'other',
      accountId: w.account['6800']!,
      memo: 'Bank fee',
    });
    const lines = await w.org.query<{ number: string; debit: string; credit: string }>(
      `select a.number, l.debit_cents::text as debit, l.credit_cents::text as credit from ledger.bank_matches m join ledger.journal_lines l on l.entry_id = m.entity_id join ledger.accounts a on a.id = l.account_id where m.bank_line_id = $1 order by l.line_no`,
      [fee],
    );
    expect(lines).toEqual([
      { number: '6800', debit: '3500', credit: '0' },
      { number: '1000', debit: '0', credit: '3500' },
    ]);
    await deleteBankRule(w.roles.bookkeeper, rule);
  });

  it('marks a line not ours only with a note, and undoes a match', async () => {
    const odd = await lineId(w, w.checking, 'ODD LINE');
    expect(await failure(markNotOurs(w.roles.bookkeeper, odd, '  '))).toMatchObject({ code: 'VALIDATION' });
    await markNotOurs(w.roles.bookkeeper, odd, 'Bank error');
    await undoLine(w.roles.bookkeeper, odd);
    expect(
      (
        await w.org.query<{ status: string; note: string | null }>(
          `select status, note from ledger.bank_lines where id = $1`,
          [odd],
        )
      )[0],
    ).toEqual({ status: 'unmatched', note: null });
    const apex = await lineId(w, w.checking, 'ACH CREDIT APEX');
    await undoLine(w.roles.bookkeeper, apex);
    expect(
      (
        await w.org.query<{ live: number }>(
          `select count(*)::int as live from ledger.bank_matches where bank_line_id = $1 and removed_at is null`,
          [apex],
        )
      )[0]!.live,
    ).toBe(0);
    const view = await bankAccountView(w.roles.bookkeeper, w.checking, { view: 'to_match' });
    expect(view.lines.find((row) => row.id === apex)?.best?.kind).toBe('record');
    await confirmMatch(
      w.roles.bookkeeper,
      apex,
      view.lines.find((row) => row.id === apex)!.best!.choice as never,
    );
  });

  it('finishes a reconciliation only at a $0.00 difference, then locks its lines until an admin reopens it', async () => {
    // The bank starts $1.00 above the books on Oct 31: every line can match and the books still disagree.
    const [book] = await w.org.query<{ net: string }>(
      `select coalesce(sum(debit_cents - credit_cents), 0)::text as net from ledger.journal_lines where org_id = $1 and account_id = $2 and entry_date <= '2026-10-31'`,
      [w.org.orgId, w.account['1000']],
    );
    const bookAtOpening = B(book!.net);
    await saveBankAccountDetails(w.roles.bookkeeper, w.checking, {
      last4: '7781',
      openingBalanceCents: bookAtOpening + B(100),
      openingDate: '2026-10-31',
    });
    const unmatched = await unmatchedLines(w.roles.bookkeeper, { asOf: '2026-11-30' });
    const waitingOnChecking = unmatched.rows
      .filter((row) => row.bankAccountId === w.checking)
      .reduce((sum, row) => sum + B(row.amountCents), B(0));
    const view = await reconcileView(w.roles.bookkeeper, w.checking, {
      endDate: '2026-11-30',
      endBalanceCents: B(0),
    });
    const cleared = B(view.figures.clearedCents);
    // The bank's ending balance counts every line; the lines still waiting are the difference.
    const statement = cleared + waitingOnChecking;
    const short = await failure(
      saveReconciliation(w.roles.bookkeeper, {
        bankAccountId: w.checking,
        endDate: '2026-11-30',
        endBalanceCents: statement,
        finish: true,
      }),
    );
    if (waitingOnChecking !== B(0)) expect(short).toMatchObject({ code: 'VALIDATION' });
    // The database refuses a finished row whose cleared balance is not the statement's.
    await expect(
      w.org.query(
        `insert into ledger.reconciliations (org_id, bank_account_id, statement_end_date, statement_end_balance_cents, cleared_cents, status) values ($1, $2, '2026-11-29', 100, 99, 'finished')`,
        [w.org.orgId, w.checking],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    // Match what is left: mark the rest not ours, then it finishes at 0.
    for (const row of unmatched.rows.filter((line) => line.bankAccountId === w.checking))
      await markNotOurs(w.roles.bookkeeper, row.id, 'Test clean up');
    // Every line is dealt with, so the lines tie out, but the books are $1.00 below the bank: no finish.
    const apart = await reconcileView(w.roles.bookkeeper, w.checking, {
      endDate: '2026-11-30',
      endBalanceCents: statement,
    });
    expect(apart.figures).toMatchObject({ differenceCents: '0', canFinish: false });
    expect(apart.figures.books.differenceCents).toBe('100');
    const refused = await failure(
      saveReconciliation(w.roles.bookkeeper, {
        bankAccountId: w.checking,
        endDate: '2026-11-30',
        endBalanceCents: statement,
        finish: true,
      }),
    );
    expect(refused).toMatchObject({ code: 'VALIDATION' });
    expect(refused!.message).toMatch(/books and the bank are \$1\.00 apart/);
    // Start the bank where the books were, and both checks tie out.
    await saveBankAccountDetails(w.roles.bookkeeper, w.checking, {
      last4: '7781',
      openingBalanceCents: bookAtOpening,
      openingDate: '2026-10-31',
    });
    const tied = statement - B(100);
    const saved = await saveReconciliation(w.roles.bookkeeper, {
      bankAccountId: w.checking,
      endDate: '2026-11-30',
      endBalanceCents: tied,
      finish: true,
    });
    expect(saved).toMatchObject({ finished: true, differenceCents: B(0) });
    expect(saved.books?.differenceCents).toBe(B(0));
    const [row] = await w.org.query<{ status: string; cleared: string; lines: number }>(
      `select status, cleared_cents::text as cleared, cardinality(matched_line_ids) as lines from ledger.reconciliations where id = $1`,
      [saved.id],
    );
    expect(row).toMatchObject({ status: 'finished', cleared: tied.toString() });
    expect(row!.lines).toBeGreaterThan(5);
    const locked = await lineId(w, w.checking, 'BRANCH DEPOSIT');
    expect(await failure(undoLine(w.roles.bookkeeper, locked))).toMatchObject({ code: 'CONFLICT' });
    expect(
      await failure(
        saveBankAccountDetails(w.roles.bookkeeper, w.checking, {
          last4: '7781',
          openingBalanceCents: B(1),
          openingDate: '2026-10-31',
        }),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
    expect(await failure(reopenReconciliation(w.roles.bookkeeper, saved.id, 'Fix'))).toMatchObject({
      code: 'FORBIDDEN',
    });
    await reopenReconciliation(w.roles.admin, saved.id, 'A deposit went to the wrong payment');
    await undoLine(w.roles.bookkeeper, locked);
  });

  it('adds a bank account and records and voids a plain transfer', async () => {
    const id = await addBankAccount(w.owner, { name: 'Payroll checking', kind: 'bank', last4: '0042' });
    const overview = await bankOverview(w.owner);
    const payroll = overview.accounts.find((row) => row.id === id)!;
    expect(payroll).toMatchObject({ number: '1001', kind: 'bank', last4: '0042' });
    const made = await recordTransfer(w.roles.bookkeeper, {
      fromAccountId: w.account['1000']!,
      toAccountId: payroll.accountId,
      transferredOn: '2026-11-29',
      amountCents: B(250000),
      memo: 'Fund payroll',
    });
    await voidTransfer(w.roles.bookkeeper, made.id, 'Entered twice');
    const [net] = await w.org.query<{ net: string }>(
      `select coalesce(sum(debit_cents - credit_cents), 0)::text as net from ledger.journal_lines where org_id = $1 and account_id = $2`,
      [w.org.orgId, payroll.accountId],
    );
    expect(net!.net).toBe('0');
    expect(
      await failure(addBankAccount(w.roles.bookkeeper, { name: 'Nope', kind: 'bank', last4: null })),
    ).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('keeps every posted entry balanced after all of it', async () => {
    const [row] = await w.org.query<{ debit: string; credit: string }>(
      `select coalesce(sum(debit_cents), 0)::text as debit, coalesce(sum(credit_cents), 0)::text as credit from ledger.journal_lines where org_id = $1`,
      [w.org.orgId],
    );
    expect(row!.debit).toBe(row!.credit);
  });
});
