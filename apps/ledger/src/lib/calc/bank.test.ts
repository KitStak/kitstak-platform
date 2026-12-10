/**
 * Phase 6 pure rules (docs/ledger/SPEC.md 4.9, 14 "`match`", "`ofx`, `csv`"): statement files in
 * every shape, dedupe keys and the same file twice, every candidate rule of 4.9 with its window
 * edges, set matching bounds, tie breaks, one record to one line, rules, and the reconcile figures.
 */
import { describe, expect, it } from 'vitest';
import {
  dateOrder,
  normalizeDescription,
  parseBankAmount,
  parseBankDate,
  parseStatement,
  parseStatementCsv,
  withDedupeBasis,
} from '@/lib/bank-statement';
import { looksLikeOfx, ofxAmount, ofxDate, parseOfx, writeOfx } from '@/lib/ofx';
import {
  assignSuggestions,
  inWindow,
  matchWords,
  MATCH_RULES,
  paymentSets,
  ruleFor,
  sameCheck,
  suggestMatches,
  type MatchLine,
  type MatchPools,
  type MatchRecord,
  type WaitingPayment,
} from './match';
import { booksVsBank, reconcile } from './reconcile';

const B = (n: number | string) => BigInt(n);
const line = (over: Partial<MatchLine> = {}): MatchLine => ({
  id: 'L1',
  postedOn: '2026-11-20',
  amountCents: B(800000),
  description: 'DEPOSIT',
  checkNumber: null,
  accountKind: 'bank',
  ...over,
});
const record = (over: Partial<MatchRecord> = {}): MatchRecord => ({
  type: 'deposit',
  id: 'R1',
  date: '2026-11-19',
  amountCents: B(800000),
  label: 'Deposit of 1 payment',
  words: [],
  reference: null,
  ...over,
});
const waiting = (id: string, date: string, cents: number, words: string[] = []): WaitingPayment => ({
  id,
  date,
  amountCents: B(cents),
  label: `${id} from a customer`,
  words,
});
const pools = (over: Partial<MatchPools> = {}): MatchPools => ({
  records: [],
  waiting: [],
  otherLines: [],
  ...over,
});

describe('bank dates and amounts', () => {
  it('reads the date shapes banks write', () => {
    expect(parseBankDate('2026-11-14')).toBe('2026-11-14');
    expect(parseBankDate('11/14/2026')).toBe('2026-11-14');
    expect(parseBankDate('11/14/26')).toBe('2026-11-14');
    expect(parseBankDate('20261114')).toBe('2026-11-14');
    expect(parseBankDate('14-Nov-2026')).toBe('2026-11-14');
    expect(parseBankDate('Nov 14, 2026')).toBe('2026-11-14');
    expect(parseBankDate('02/30/2026')).toBeNull();
    expect(parseBankDate('soon')).toBeNull();
  });

  it('reads day first files when any day is over 12', () => {
    expect(dateOrder(['03/04/2026', '25/04/2026'])).toBe('dmy');
    expect(dateOrder(['03/04/2026', '04/12/2026'])).toBe('mdy');
    expect(parseBankDate('03/04/2026', 'dmy')).toBe('2026-04-03');
  });

  it('reads amounts with symbols, commas, brackets and trailing minus', () => {
    expect(parseBankAmount('$1,234.50')).toBe(B(123450));
    expect(parseBankAmount('-45.00')).toBe(B(-4500));
    expect(parseBankAmount('(45.00)')).toBe(B(-4500));
    expect(parseBankAmount('45.00-')).toBe(B(-4500));
    expect(parseBankAmount('+12')).toBe(B(1200));
    expect(parseBankAmount("'-8500.00")).toBe(B(-850000));
    expect(parseBankAmount('')).toBeNull();
    expect(parseBankAmount('abc')).toBeNull();
  });
});

describe('CSV statements', () => {
  it('reads one amount column, the balance on the last line, and money totals', () => {
    const csv =
      'Date,Description,Amount,Balance,Check Number\n11/02/2026,DEPOSIT,8000.00,108000.00,\n11/03/2026,CHECK 1187,-185.00,107815.00,1187\n';
    const parsed = parseStatementCsv(csv);
    expect(parsed.fatal).toBeNull();
    expect(parsed.lines.map((row) => [row.postedOn, row.amountCents, row.checkNumber])).toEqual([
      ['2026-11-02', B(800000), null],
      ['2026-11-03', B(-18500), '1187'],
    ]);
    expect(parsed.endBalanceCents).toBe(B(10781500));
    expect(parsed.endDate).toBe('2026-11-03');
    expect(parsed.moneyInCents).toBe(B(800000));
    expect(parsed.moneyOutCents).toBe(B(18500));
  });

  it('reads money in and money out columns, and newest first files', () => {
    const csv =
      'Posting Date,Details,Debit,Credit,Running Balance\n2026-11-05,FEE,25.00,,999.75\n2026-11-01,PAYMENT IN,,1000.00,1024.75\n';
    const parsed = parseStatementCsv(csv);
    expect(parsed.lines.map((row) => row.amountCents)).toEqual([B(-2500), B(100000)]);
    expect(parsed.endBalanceCents).toBe(B(99975));
  });

  it('signs unsigned amounts by a debit or credit column', () => {
    const parsed = parseStatementCsv(
      'Date,Description,Amount,Type\n2026-11-02,ACH OUT,45.00,DEBIT\n2026-11-02,ACH IN,10.00,CREDIT\n',
    );
    expect(parsed.lines.map((row) => row.amountCents)).toEqual([B(-4500), B(1000)]);
  });

  it('lists rows it cannot read instead of guessing, and says what is missing', () => {
    const parsed = parseStatementCsv(
      'Date,Description,Amount\nnot a date,X,1.00\n2026-11-02,Y,abc\n2026-11-03,Z,0.00\n2026-11-04,OK,2.00\n',
    );
    expect(parsed.lines).toHaveLength(1);
    expect(parsed.problems.map((problem) => problem.row)).toEqual([2, 3, 4]);
    expect(parseStatementCsv('Date,Description\n2026-11-02,Y\n').fatal).toMatch(/amount/);
    expect(parseStatementCsv('Foo,Bar,Amount\n1,2,3\n').fatal).toMatch(/date column/);
  });

  it('uses columns a person picked by hand', () => {
    const parsed = parseStatement('A,B,C\n2026-11-02,COFFEE,-4.50\n', {
      a: 'date',
      b: 'description',
      c: 'amount',
    });
    expect(parsed.fatal).toBeNull();
    expect(parsed.lines[0]).toMatchObject({
      postedOn: '2026-11-02',
      description: 'COFFEE',
      amountCents: B(-450),
    });
  });
});

describe('dedupe keys', () => {
  it('uses the bank id when there is one, else the line and how many identical lines came before it', () => {
    const lines = withDedupeBasis([
      { postedOn: '2026-11-02', amountCents: B(-2500), description: 'FEE', fitid: null },
      { postedOn: '2026-11-02', amountCents: B(-2500), description: ' fee ', fitid: null },
      { postedOn: '2026-11-02', amountCents: B(-2500), description: 'FEE', fitid: 'ABC' },
    ]);
    expect(lines.map((row) => row.dedupeBasis)).toEqual([
      'line|2026-11-02|-2500|fee|1',
      'line|2026-11-02|-2500|fee|2',
      'fitid|ABC',
    ]);
    expect(normalizeDescription('  A   b ')).toBe('a b');
  });

  it('gives the same file the same keys twice, so it adds nothing', () => {
    const csv =
      'Date,Description,Amount\n2026-11-02,FEE,-25.00\n2026-11-02,FEE,-25.00\n2026-11-03,DEPOSIT,100.00\n';
    expect(parseStatement(csv).lines.map((row) => row.dedupeBasis)).toEqual(
      parseStatement(csv).lines.map((row) => row.dedupeBasis),
    );
    expect(new Set(parseStatement(csv).lines.map((row) => row.dedupeBasis)).size).toBe(3);
  });
});

describe('OFX and QFX', () => {
  const ofx = writeOfx({
    kind: 'card',
    accountId: '4111222233334417',
    currency: 'USD',
    start: '2026-11-01',
    end: '2026-11-30',
    endBalanceCents: B(-245000),
    lines: [
      { postedOn: '2026-11-21', amountCents: B(-6418), name: 'AMZN MKTP US & CO', fitid: 'F1' },
      { postedOn: '2026-11-26', amountCents: B(150000), name: 'PAYMENT THANK YOU', fitid: 'F2' },
    ],
  });

  it('reads SGML transactions, the ending balance, currency, card kind and last 4', () => {
    expect(looksLikeOfx(ofx)).toBe(true);
    const parsed = parseOfx(ofx);
    expect(parsed.lines.map((row) => [row.postedOn, row.amountCents, row.fitid, row.description])).toEqual([
      ['2026-11-21', B(-6418), 'F1', 'AMZN MKTP US & CO'],
      ['2026-11-26', B(150000), 'F2', 'PAYMENT THANK YOU'],
    ]);
    expect(parsed).toMatchObject({
      endBalanceCents: B(-245000),
      endDate: '2026-11-30',
      currency: 'USD',
      accountLast4: '4417',
      kind: 'card',
    });
  });

  it('reads XML OFX 2 the same way, with closing tags and a check number', () => {
    const xml =
      '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD</CURDEF><BANKTRANLIST><STMTTRN><TRNTYPE>CHECK</TRNTYPE><DTPOSTED>20261105000000.000[-5:EST]</DTPOSTED><TRNAMT>-185.00</TRNAMT><FITID>X9</FITID><CHECKNUM>1187</CHECKNUM><NAME>CHECK</NAME></STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1000.00</BALAMT><DTASOF>20261130</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
    const parsed = parseStatement(xml);
    expect(parsed.format).toBe('ofx');
    expect(parsed.lines[0]).toMatchObject({
      postedOn: '2026-11-05',
      amountCents: B(-18500),
      checkNumber: '1187',
      dedupeBasis: 'fitid|X9',
    });
    expect(parsed.endBalanceCents).toBe(B(100000));
  });

  it('reads OFX amounts and dates in their odd forms', () => {
    expect(ofxAmount('-45,00')).toBe(B(-4500));
    expect(ofxAmount('+1200')).toBe(B(120000));
    expect(ofxDate('20261114')).toBe('2026-11-14');
    expect(ofxDate('2026')).toBeNull();
  });

  it('lists a transaction with no date or amount', () => {
    const parsed = parseOfx(
      'OFXHEADER:100\n<OFX><STMTTRN><TRNAMT>-1.00<FITID>A</STMTTRN><STMTTRN><DTPOSTED>20261101<FITID>B</STMTTRN></OFX>',
    );
    expect(parsed.lines).toHaveLength(0);
    expect(parsed.problems).toHaveLength(2);
  });
});

describe('match: money in (SPEC 4.9)', () => {
  it('suggests the recorded deposit for the 4.4 example: 800000 waiting, deposited, on the statement', () => {
    const found = suggestMatches(line(), pools({ records: [record()] }));
    expect(found[0]).toMatchObject({ kind: 'record', tier: 1, daysApart: 1 });
  });

  it('uses the window: from 10 days before to 3 days after the line', () => {
    const base = line();
    expect(inWindow(base, '2026-11-10', 'deposit')).toBe(true);
    expect(inWindow(base, '2026-11-09', 'deposit')).toBe(false);
    expect(inWindow(base, '2026-11-23', 'deposit')).toBe(true);
    expect(inWindow(base, '2026-11-24', 'deposit')).toBe(false);
    expect(suggestMatches(base, pools({ records: [record({ date: '2026-11-09' })] }))).toEqual([]);
  });

  it('never suggests a different amount', () => {
    expect(suggestMatches(line(), pools({ records: [record({ amountCents: B(799999) })] }))).toEqual([]);
  });

  it('falls back to one waiting payment, then a set, only when no record is in Ledger', () => {
    const one = suggestMatches(line(), pools({ waiting: [waiting('P1', '2026-11-18', 800000)] }));
    expect(one[0]).toMatchObject({ kind: 'payments', tier: 2, size: 1 });
    const set = suggestMatches(
      line({ amountCents: B(265350) }),
      pools({
        waiting: [
          waiting('P1', '2026-11-12', 190350),
          waiting('P2', '2026-11-12', 75000),
          waiting('P3', '2026-11-12', 5),
        ],
      }),
    );
    expect(set[0]).toMatchObject({ kind: 'payments', tier: 3, size: 2 });
    const withRecord = suggestMatches(
      line(),
      pools({ records: [record()], waiting: [waiting('P1', '2026-11-18', 800000)] }),
    );
    expect(withRecord.map((row) => row.kind)).toEqual(['record']);
    const always = suggestMatches(
      line(),
      pools({ records: [record()], waiting: [waiting('P1', '2026-11-18', 800000)] }),
      { sets: 'always' },
    );
    expect(always.map((row) => row.kind)).toEqual(['record', 'payments']);
  });

  it('bounds sets: at most 6 payments, from the 20 nearest', () => {
    const seven = Array.from({ length: 7 }, (_, i) => waiting(`S${i}`, '2026-11-19', 100));
    expect(paymentSets(B(700), seven, '2026-11-20')).toEqual([]);
    expect(paymentSets(B(600), seven, '2026-11-20')[0]).toHaveLength(MATCH_RULES.setMaxPayments);
    const far = waiting('FAR', '2026-11-11', 50);
    const near = Array.from({ length: 20 }, (_, i) => waiting(`N${i}`, '2026-11-20', 1000 + i));
    expect(paymentSets(B(1050), [...near, far], '2026-11-20')).toEqual([]);
    expect(
      paymentSets(B(1050), [...near.slice(0, 19), far], '2026-11-20').map((set) => set.map((p) => p.id)),
    ).toEqual([['N0', 'FAR']]);
  });

  it('breaks ties by fewest days apart, then the description naming the invoice or customer', () => {
    const a = record({
      id: 'A',
      date: '2026-11-15',
      type: 'payment',
      words: ['PMT-1001', 'Harbor Roast Collective'],
    });
    const b = record({
      id: 'B',
      date: '2026-11-18',
      type: 'payment',
      words: ['PMT-1002', 'Apex Threads Co.'],
    });
    expect(suggestMatches(line(), pools({ records: [a, b] }))[0]).toMatchObject({ record: { id: 'B' } });
    const c = record({
      id: 'C',
      date: '2026-11-18',
      type: 'payment',
      words: ['PMT-1003', 'Harbor Roast Collective', 'INV-1042'],
    });
    const named = suggestMatches(
      line({ description: 'ACH CREDIT HARBOR ROAST INV-1042' }),
      pools({ records: [b, c] }),
    );
    expect(named[0]).toMatchObject({ record: { id: 'C' } });
    expect(named[0]!.wordHits).toBeGreaterThan(0);
    expect(matchWords('INV-1042 Harbor')).toEqual(new Set(['INV1042', 'INV', '1042', 'HARBOR']));
  });
});

describe('match: money out, cards, transfers', () => {
  const out = line({ amountCents: B(-790000), description: 'CHECK 5102', checkNumber: '5102' });

  it('lets a check number match win over a closer date', () => {
    const near = record({
      id: 'NEAR',
      type: 'bill_payment',
      amountCents: B(-790000),
      date: '2026-11-20',
      reference: '9999',
    });
    const check = record({
      id: 'CHK',
      type: 'bill_payment',
      amountCents: B(-790000),
      date: '2026-11-12',
      reference: '5102',
    });
    const found = suggestMatches(out, pools({ records: [near, check] }));
    expect(found.map((row) => (row.kind === 'record' ? row.record.id : ''))).toEqual(['CHK', 'NEAR']);
    expect(found[0]!.tier).toBe(0);
    expect(sameCheck(null, 'CHECK #5102', '5102')).toBe(true);
    expect(sameCheck('05102', '', '5102')).toBe(true);
  });

  it('uses 3 days either side for card charges', () => {
    const charge = line({ accountKind: 'card', amountCents: B(-12999), postedOn: '2026-11-25' });
    expect(inWindow(charge, '2026-11-22', 'expense')).toBe(true);
    expect(inWindow(charge, '2026-11-21', 'expense')).toBe(false);
    expect(inWindow(charge, '2026-11-28', 'expense')).toBe(true);
    expect(inWindow(charge, '2026-11-29', 'expense')).toBe(false);
    const expense = record({
      type: 'expense',
      amountCents: B(-12999),
      date: '2026-11-24',
      words: ['EXP-1008', 'Amazon Business'],
    });
    expect(
      suggestMatches({ ...charge, description: 'AMAZON BUSINESS' }, pools({ records: [expense] }))[0],
    ).toMatchObject({ kind: 'record', wordHits: 2 });
  });

  it('pairs equal and opposite lines in two accounts, 3 days either side', () => {
    const checking = line({
      id: 'CHK',
      amountCents: B(-150000),
      postedOn: '2026-11-25',
      description: 'PAYMENT TO CARD',
    });
    const other = {
      id: 'CARD',
      bankAccountId: 'acct-card',
      accountName: 'Company card',
      postedOn: '2026-11-26',
      amountCents: B(150000),
      description: 'PAYMENT THANK YOU',
    };
    expect(suggestMatches(checking, pools({ otherLines: [other] }))[0]).toMatchObject({
      kind: 'transfer_pair',
      tier: 4,
    });
    expect(suggestMatches(checking, pools({ otherLines: [{ ...other, postedOn: '2026-11-29' }] }))).toEqual(
      [],
    );
    expect(suggestMatches(checking, pools({ otherLines: [{ ...other, amountCents: B(-150000) }] }))).toEqual(
      [],
    );
  });
});

describe('assigning suggestions across lines', () => {
  it('offers one record to one line: the closer line gets it, the other falls to its next one', () => {
    const lines = [line({ id: 'L1', postedOn: '2026-11-20' }), line({ id: 'L2', postedOn: '2026-11-22' })];
    const r1 = record({ id: 'R1', date: '2026-11-21' });
    const r2 = record({ id: 'R2', date: '2026-11-14' });
    const got = assignSuggestions(lines, pools({ records: [r1, r2] }));
    const best = (id: string) => {
      const found = got.get(id)?.best;
      return found?.kind === 'record' ? found.record.id : null;
    };
    expect(best('L1')).not.toBe(best('L2'));
    expect(new Set([best('L1'), best('L2')])).toEqual(new Set(['R1', 'R2']));
  });

  it('shows a transfer pair on both lines when both are on the page', () => {
    const a = line({ id: 'A', amountCents: B(-1000) });
    const b = line({ id: 'B', amountCents: B(1000) });
    const others = [
      {
        id: 'A',
        bankAccountId: 'x',
        accountName: 'Checking',
        postedOn: a.postedOn,
        amountCents: a.amountCents,
        description: '',
      },
      {
        id: 'B',
        bankAccountId: 'y',
        accountName: 'Card',
        postedOn: b.postedOn,
        amountCents: b.amountCents,
        description: '',
      },
    ];
    const got = assignSuggestions([a, b], pools({ otherLines: others }));
    expect(got.get('A')?.best).toMatchObject({ kind: 'transfer_pair', line: { id: 'B' } });
    expect(got.get('B')?.best).toMatchObject({ kind: 'transfer_pair', line: { id: 'A' } });
  });

  it('leaves a line with nothing behind it without a suggestion', () => {
    expect(
      assignSuggestions([line({ amountCents: B(-2500), description: 'MONTHLY SERVICE FEE' })], pools()).get(
        'L1',
      )?.best,
    ).toBeNull();
  });
});

describe('bank rules', () => {
  it('picks the first active rule in order whose words appear, for this account or all', () => {
    const rules = [
      { id: 'r2', contains: 'fee', active: true, bankAccountId: null, position: 2 },
      { id: 'r1', contains: 'SERVICE FEE', active: true, bankAccountId: 'acct', position: 1 },
      { id: 'r0', contains: 'service', active: false, bankAccountId: null, position: 0 },
      { id: 'r3', contains: 'monthly', active: true, bankAccountId: 'other', position: 0 },
    ];
    expect(ruleFor(rules, 'MONTHLY SERVICE FEE', 'acct')?.id).toBe('r1');
    expect(ruleFor(rules, 'MONTHLY SERVICE FEE', 'card')?.id).toBe('r2');
    expect(ruleFor(rules, 'DEPOSIT', 'acct')).toBeNull();
  });
});

describe('reconcile (SPEC 4.9)', () => {
  const lines = [
    { id: 'a', postedOn: '2026-10-31', amountCents: B(999), status: 'matched' as const },
    { id: 'b', postedOn: '2026-11-02', amountCents: B(800000), status: 'matched' as const },
    { id: 'c', postedOn: '2026-11-05', amountCents: B(-18500), status: 'unmatched' as const },
    { id: 'd', postedOn: '2026-11-06', amountCents: B(-500), status: 'not_ours' as const },
    { id: 'e', postedOn: '2026-12-01', amountCents: B(100), status: 'matched' as const },
  ];

  it('counts matched and not ours lines after the starting date through the end date', () => {
    const figures = reconcile({
      openingCents: B(1000000),
      openingDate: '2026-10-31',
      endDate: '2026-11-30',
      endBalanceCents: B(1781000),
      lines,
    });
    expect(figures.clearedLineIds).toEqual(['b', 'd']);
    expect(figures.clearedCents).toBe(B(1799500));
    expect(figures.waitingCents).toBe(B(-18500));
    expect(figures.differenceCents).toBe(B(-18500));
    expect(figures.canFinish).toBe(false);
  });

  it('finishes only at a $0.00 difference', () => {
    const matched = lines.map((row) => (row.id === 'c' ? { ...row, status: 'matched' as const } : row));
    const figures = reconcile({
      openingCents: B(1000000),
      openingDate: '2026-10-31',
      endDate: '2026-11-30',
      endBalanceCents: B(1781000),
      lines: matched,
    });
    expect(figures.differenceCents).toBe(B(0));
    expect(figures.canFinish).toBe(true);
    expect(
      reconcile({
        openingCents: B(1000000),
        openingDate: '2026-10-31',
        endDate: '2026-11-30',
        endBalanceCents: B(1781001),
        lines: matched,
      }).canFinish,
    ).toBe(false);
  });

  it('books vs bank: book balance less what has not cleared, plus bank errors, must be the statement too', () => {
    const matched = lines.map((row) => (row.id === 'c' ? { ...row, status: 'matched' as const } : row));
    // Books: 1,000,000 at the start, the 800,000 deposit and the 18,500 check (both cleared), and a
    // 200,000 check written on the 29th that the bank has not cashed yet: 1,581,500 in the books.
    const books = {
      bookEndCents: B(1781500 - 200000),
      unclearedInCents: B(0),
      unclearedOutCents: B(200000),
      notOursCents: B(-500),
    };
    const figures = reconcile({
      openingCents: B(1000000),
      openingDate: '2026-10-31',
      endDate: '2026-11-30',
      endBalanceCents: B(1781000),
      lines: matched,
      books,
    });
    expect(figures.differenceCents).toBe(B(0));
    expect(figures.books).toMatchObject({ adjustedCents: B(1781000), differenceCents: B(0) });
    expect(figures.canFinish).toBe(true);
  });

  it('refuses to finish when every line is matched but the books disagree with the bank', () => {
    const matched = lines.map((row) => (row.id === 'c' ? { ...row, status: 'matched' as const } : row));
    // The books are 83,646.54 short of the bank (a starting balance that does not match the books).
    const books = {
      bookEndCents: B(1781500 - 8364654),
      unclearedInCents: B(0),
      unclearedOutCents: B(0),
      notOursCents: B(-500),
    };
    const figures = reconcile({
      openingCents: B(1000000),
      openingDate: '2026-10-31',
      endDate: '2026-11-30',
      endBalanceCents: B(1781000),
      lines: matched,
      books,
    });
    expect(figures.differenceCents).toBe(B(0));
    expect(figures.books?.differenceCents).toBe(B(8364654));
    expect(figures.canFinish).toBe(false);
  });

  it('a deposit in the books that the bank has not shown yet is added back the other way', () => {
    expect(
      booksVsBank(
        { bookEndCents: B(150000), unclearedInCents: B(50000), unclearedOutCents: B(0), notOursCents: B(0) },
        B(100000),
      ),
    ).toMatchObject({ adjustedCents: B(100000), differenceCents: B(0) });
  });
});
