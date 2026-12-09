/**
 * Bank statements in (docs/ledger/SPEC.md 4.9, 7.1 "Bank lines"): a CSV with a date, a description
 * and either one amount or money in and money out columns (optional balance, check number and bank
 * id), or an OFX or QFX file. Both become the same lines, money in positive, and each line gets its
 * dedupe basis: the bank's own id (`FITID`) when there is one, else the date, amount, description
 * and how many identical lines came before it in the same file. So the same file twice adds nothing.
 * Pure: the server hashes the basis.
 */
import { mapHeaders, normalizeHeader, parseCsv, type MappableColumn } from '@/lib/csv';
import { isIsoDate } from '@/lib/dates';
import { parseMoney, type Cents } from '@/lib/money';
import { looksLikeOfx, parseOfx } from '@/lib/ofx';

export const STATEMENT_MAX_LINES = 10_000;
export const STATEMENT_MAX_BYTES = 5 * 1024 * 1024;

export const STATEMENT_COLUMNS: readonly MappableColumn[] = [
  {
    key: 'date',
    label: 'Date',
    required: true,
    aliases: [
      'posted date',
      'posting date',
      'transaction date',
      'trans date',
      'post date',
      'booking date',
      'effective date',
      'date posted',
      'value date',
    ],
  },
  {
    key: 'description',
    label: 'Description',
    required: true,
    aliases: [
      'memo',
      'details',
      'payee',
      'name',
      'transaction description',
      'narrative',
      'merchant',
      'description 1',
      'transaction details',
    ],
  },
  { key: 'amount', label: 'Amount', aliases: ['transaction amount', 'amount usd', 'net amount', 'amt'] },
  {
    key: 'money_in',
    label: 'Money in',
    aliases: [
      'credit',
      'credits',
      'deposit',
      'deposits',
      'paid in',
      'amount in',
      'credit amount',
      'money in',
    ],
  },
  {
    key: 'money_out',
    label: 'Money out',
    aliases: [
      'debit',
      'debits',
      'withdrawal',
      'withdrawals',
      'paid out',
      'amount out',
      'debit amount',
      'money out',
    ],
  },
  {
    key: 'balance',
    label: 'Balance',
    aliases: ['running balance', 'ending balance', 'running bal', 'balance usd'],
  },
  {
    key: 'check_number',
    label: 'Check number',
    aliases: [
      'check',
      'check no',
      'cheque number',
      'check num',
      'chk',
      'check or slip',
      'check or slip number',
    ],
  },
  { key: 'fitid', label: 'Bank id', aliases: ['transaction id', 'bank id', 'trans id', 'fitid'] },
  {
    key: 'direction',
    label: 'Debit or credit',
    aliases: ['type', 'transaction type', 'debit or credit', 'cr dr', 'dr cr', 'credit or debit'],
  },
];

export interface StatementLine {
  /** Row in the file (the CSV's spreadsheet row, or the OFX transaction number). */
  readonly row: number;
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly fitid: string | null;
  /** The running balance after this line, when the file has one. */
  readonly balanceCents: Cents | null;
  /** What the dedupe key is made from. */
  readonly dedupeBasis: string;
}

export interface StatementProblem {
  readonly row: number | null;
  readonly message: string;
}

export interface ParsedStatement {
  readonly format: 'csv' | 'ofx';
  readonly lines: readonly StatementLine[];
  readonly problems: readonly StatementProblem[];
  /** A problem with the whole file: nothing can be brought in. */
  readonly fatal: string | null;
  readonly endBalanceCents: Cents | null;
  readonly endDate: string | null;
  readonly startDate: string | null;
  readonly currency: string | null;
  readonly accountLast4: string | null;
  /** For a CSV: which header feeds which column (`null` = ignored). */
  readonly columns: readonly { readonly header: string; readonly column: string | null }[];
  readonly moneyInCents: Cents;
  readonly moneyOutCents: Cents;
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');
const make = (y: number, m: number, d: number): string | null => {
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return isIsoDate(iso) ? iso : null;
};
const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

/** Which way a file writes `03/04/2026`: month first unless any date's first part is over 12. */
export function dateOrder(values: readonly string[]): 'mdy' | 'dmy' {
  for (const value of values) {
    const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(value.trim());
    if (match && Number(match[1]) > 12 && Number(match[2]) <= 12) return 'dmy';
  }
  return 'mdy';
}

/** A bank's date: `2026-11-14`, `11/14/2026`, `11/14/26`, `20261114`, `14-Nov-2026`, `Nov 14, 2026`. Null when unreadable. */
export function parseBankDate(value: string, order: 'mdy' | 'dmy' = 'mdy'): string | null {
  const text = value.trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) return make(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (match) return make(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(text.split(/\s+/)[0] ?? '');
  if (match) {
    const a = Number(match[1]);
    const b = Number(match[2]);
    const y = fullYear(Number(match[3]));
    return order === 'dmy' ? make(y, b, a) : make(y, a, b);
  }
  match = /^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*[\s-,]+(\d{2,4})$/.exec(text);
  if (match) {
    const month = MONTHS[match[2]!.toLowerCase()];
    return month ? make(fullYear(Number(match[3])), month, Number(match[1])) : null;
  }
  match = /^([A-Za-z]{3,4})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(text);
  if (match) {
    const month = MONTHS[match[1]!.toLowerCase()];
    return month ? make(Number(match[3]), month, Number(match[2])) : null;
  }
  return null;
}

/** A bank's amount: `$1,234.50`, `-45.00`, `(45.00)`, `45.00-`, `+12`. Blank is null. */
export function parseBankAmount(value: string): Cents | null {
  // A leading apostrophe is a spreadsheet's formula guard (Ledger's own exports write one), not part of the number.
  let text = value.trim().replace(/^'/, '').replace(/\s/g, '').replace(/^\+/, '');
  if (text === '') return null;
  if (/^[^-]+-$/.test(text)) text = `-${text.slice(0, -1)}`;
  text = text.replace(/^-\$/, '-').replace(/^\$-/, '-');
  return parseMoney(text);
}

/** Lower case, one space between words: two spellings of the same description dedupe alike. */
export function normalizeDescription(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Gives each line its dedupe basis. `n` counts identical (date, amount, description) lines in this
 * file, so two real $25.00 fees on one day stay two lines, and the same file again adds nothing.
 */
export function withDedupeBasis<
  T extends { postedOn: string; amountCents: Cents; description: string; fitid: string | null },
>(lines: readonly T[]): (T & { dedupeBasis: string })[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    if (line.fitid) return { ...line, dedupeBasis: `fitid|${line.fitid.trim()}` };
    const key = `${line.postedOn}|${line.amountCents.toString()}|${normalizeDescription(line.description)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { ...line, dedupeBasis: `line|${key}|${n}` };
  });
}

function sign(direction: string): 1 | -1 | 0 {
  const text = direction.toLowerCase();
  if (/(debit|\bdr\b|withdraw|check|\bfee)/.test(text)) return -1;
  if (/(credit|\bcr\b|deposit)/.test(text)) return 1;
  return 0;
}

function totals(lines: readonly { amountCents: Cents }[]): { moneyInCents: Cents; moneyOutCents: Cents } {
  let moneyIn = BigInt(0);
  let moneyOut = BigInt(0);
  for (const line of lines) {
    if (line.amountCents > BigInt(0)) moneyIn += line.amountCents;
    else moneyOut -= line.amountCents;
  }
  return { moneyInCents: moneyIn, moneyOutCents: moneyOut };
}

const range = (lines: readonly { postedOn: string }[]) => {
  const dates = lines.map((line) => line.postedOn).sort();
  return { startDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null };
};

function empty(format: 'csv' | 'ofx', fatal: string): ParsedStatement {
  return {
    format,
    lines: [],
    problems: [],
    fatal,
    endBalanceCents: null,
    endDate: null,
    startDate: null,
    currency: null,
    accountLast4: null,
    columns: [],
    moneyInCents: BigInt(0),
    moneyOutCents: BigInt(0),
  };
}

/** Reads a CSV statement. `preset` maps normalized headers to columns when the person picked them by hand. */
export function parseStatementCsv(
  text: string,
  preset?: Readonly<Record<string, string | null>>,
): ParsedStatement {
  const parsed = parseCsv(text, { maxRows: STATEMENT_MAX_LINES, maxBytes: STATEMENT_MAX_BYTES });
  const fatalProblem = parsed.problems.find((problem) => problem.level === 'error' && problem.row === null);
  if (fatalProblem) return empty('csv', fatalProblem.message);
  if (parsed.headers.length === 0 || parsed.rows.length === 0)
    return empty('csv', 'This file has no lines. Download the statement again as a CSV with a header row.');
  const mapping = mapHeaders(parsed.headers, STATEMENT_COLUMNS, { fuzzy: false, preset });
  const at = (column: string) => mapping.columns.indexOf(column);
  const columns = parsed.headers.map((header, index) => ({ header, column: mapping.columns[index] ?? null }));
  const iDate = at('date');
  const iDesc = at('description');
  const iAmount = at('amount');
  const iIn = at('money_in');
  const iOut = at('money_out');
  if (iDate < 0)
    return {
      ...empty('csv', 'Ledger cannot find the date column. Pick which column holds the date.'),
      columns,
    };
  if (iDesc < 0)
    return {
      ...empty('csv', 'Ledger cannot find the description column. Pick which column describes each line.'),
      columns,
    };
  if (iAmount < 0 && iIn < 0 && iOut < 0)
    return {
      ...empty(
        'csv',
        'Ledger cannot find the amount. Pick the amount column, or the money in and money out columns.',
      ),
      columns,
    };
  const iBalance = at('balance');
  const iCheck = at('check_number');
  const iFitid = at('fitid');
  const iDirection = at('direction');
  const cell = (row: readonly string[], index: number) => (index >= 0 ? (row[index] ?? '').trim() : '');
  const order = dateOrder(parsed.rows.map((row) => cell(row, iDate)));
  // A "type" column only signs amounts when the file never writes a negative amount itself.
  const amountsUnsigned =
    iAmount >= 0 &&
    parsed.rows.every((row) => {
      const value = parseBankAmount(cell(row, iAmount));
      return value === null || value >= BigInt(0);
    });
  const problems: StatementProblem[] = parsed.problems
    .filter((problem) => problem.row !== null)
    .map((problem) => ({ row: problem.row, message: problem.message }));
  const raw: Omit<StatementLine, 'dedupeBasis'>[] = [];
  parsed.rows.forEach((row, index) => {
    const rowNumber = parsed.rowNumbers[index] ?? index + 2;
    if (row.every((value) => value.trim() === '')) return;
    const postedOn = parseBankDate(cell(row, iDate), order);
    if (!postedOn) {
      problems.push({
        row: rowNumber,
        message: `Row ${rowNumber}: "${cell(row, iDate).slice(0, 30)}" is not a date Ledger can read.`,
      });
      return;
    }
    let amount: Cents | null = null;
    if (iAmount >= 0 && cell(row, iAmount) !== '') {
      amount = parseBankAmount(cell(row, iAmount));
      if (amount !== null && amountsUnsigned && iDirection >= 0 && sign(cell(row, iDirection)) === -1)
        amount = -amount;
    } else {
      const moneyIn = iIn >= 0 ? parseBankAmount(cell(row, iIn)) : null;
      const moneyOut = iOut >= 0 ? parseBankAmount(cell(row, iOut)) : null;
      if (moneyIn !== null || moneyOut !== null) {
        const inAbs = moneyIn === null ? BigInt(0) : moneyIn < BigInt(0) ? -moneyIn : moneyIn;
        const outAbs = moneyOut === null ? BigInt(0) : moneyOut < BigInt(0) ? -moneyOut : moneyOut;
        amount = inAbs - outAbs;
      }
    }
    if (amount === null) {
      problems.push({ row: rowNumber, message: `Row ${rowNumber}: Ledger cannot read the amount.` });
      return;
    }
    if (amount === BigInt(0)) {
      problems.push({ row: rowNumber, message: `Row ${rowNumber} is for $0.00, so it is left out.` });
      return;
    }
    const description = cell(row, iDesc).replace(/\s+/g, ' ').slice(0, 500);
    raw.push({
      row: rowNumber,
      postedOn,
      amountCents: amount,
      description: description || 'Bank line',
      checkNumber: cell(row, iCheck) || null,
      fitid: cell(row, iFitid) || null,
      balanceCents: iBalance >= 0 ? parseBankAmount(cell(row, iBalance)) : null,
    });
  });
  const lines = withDedupeBasis(raw);
  const { startDate, lastDate } = range(lines);
  // The statement's end balance: the running balance on the last line by date (files list newest first or last).
  let endBalance: Cents | null = null;
  if (iBalance >= 0 && lines.length > 0) {
    const newestFirst = lines.length > 1 && lines[0]!.postedOn > lines.at(-1)!.postedOn;
    const ordered = newestFirst ? lines : [...lines].reverse();
    endBalance =
      ordered.find((line) => line.postedOn === lastDate && line.balanceCents !== null)?.balanceCents ?? null;
  }
  return {
    format: 'csv',
    lines,
    problems,
    fatal: lines.length === 0 ? 'No line in this file could be read. Check the columns below.' : null,
    endBalanceCents: endBalance,
    endDate: endBalance !== null ? lastDate : null,
    startDate,
    currency: null,
    accountLast4: null,
    columns,
    ...totals(lines),
  };
}

/** Reads any statement file: OFX or QFX by its content, else CSV. */
export function parseStatement(
  text: string,
  preset?: Readonly<Record<string, string | null>>,
): ParsedStatement {
  if (text.length > STATEMENT_MAX_BYTES)
    return empty('csv', 'This file is over 5 MB. Download a shorter date range from your bank.');
  if (!looksLikeOfx(text)) return parseStatementCsv(text, preset);
  const ofx = parseOfx(text);
  if (ofx.lines.length > STATEMENT_MAX_LINES)
    return empty(
      'ofx',
      `This file has more than ${STATEMENT_MAX_LINES.toLocaleString('en-US')} lines. Download a shorter date range from your bank.`,
    );
  const lines = withDedupeBasis(
    ofx.lines.map((line) => ({
      row: line.row,
      postedOn: line.postedOn,
      amountCents: line.amountCents,
      description: line.description,
      checkNumber: line.checkNumber,
      fitid: line.fitid,
      balanceCents: null,
    })),
  );
  const { startDate } = range(lines);
  return {
    format: 'ofx',
    lines,
    problems: ofx.problems,
    fatal:
      lines.length === 0
        ? 'No transaction in this file could be read. Download the statement again as OFX, QFX or CSV.'
        : null,
    endBalanceCents: ofx.endBalanceCents,
    endDate: ofx.endDate,
    startDate,
    currency: ofx.currency,
    accountLast4: ofx.accountLast4,
    columns: [],
    ...totals(lines),
  };
}

/** The preset key for a hand picked mapping: normalized header to column. */
export function statementPreset(
  pairs: readonly { readonly header: string; readonly column: string | null }[],
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const pair of pairs) out[normalizeHeader(pair.header)] = pair.column;
  return out;
}
