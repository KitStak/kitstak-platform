/**
 * QuickBooks' TrialBalance report (Accounting API v3, `reports/TrialBalance`), pure. Intuit's
 * documented shape: `Columns.Column` names the columns (an Account column, then Debit and Credit
 * money columns), `Rows.Row` holds data rows whose `ColData[0]` carries the account name and id, and
 * Section rows (with `Header`, nested `Rows` and a `Summary`) for groups and the grand total. The
 * parser walks every level, reads the Debit and Credit columns by their titles, and reads amounts as
 * exact cents (no floats), so a comma, a currency sign or a negative in brackets reads right.
 */

type Cell = { readonly value?: unknown; readonly id?: unknown };
type ReportRow = {
  readonly type?: unknown;
  readonly ColData?: readonly Cell[];
  readonly Rows?: { readonly Row?: readonly ReportRow[] };
  readonly Header?: unknown;
  readonly Summary?: unknown;
};
type Column = {
  readonly ColTitle?: unknown;
  readonly ColType?: unknown;
  readonly MetaData?: readonly { readonly Name?: unknown; readonly Value?: unknown }[];
};

export interface ReportBalance {
  readonly name: string;
  /** Debits positive. */
  readonly cents: bigint;
}

const MONEY = /^(\d+)(?:\.(\d+))?$/;

/** An amount as a report writes it ("1201.5", "1,201.50", "-12.00", "(12.00)", "$3.10", 4.5) in exact cents. */
export function reportMoneyToCents(value: unknown): bigint {
  if (value === null || value === undefined) return BigInt(0);
  let text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : String(value);
  text = text.trim().replace(/[,$\s]/g, '');
  if (text === '') return BigInt(0);
  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  const match = MONEY.exec(text);
  if (!match) return BigInt(0);
  const fraction = match[2] ?? '';
  let cents = BigInt(match[1]!) * BigInt(100) + BigInt((fraction + '00').slice(0, 2));
  // Beyond two places rounds half away from zero.
  if (fraction.length > 2 && Number(fraction[2]) >= 5) cents += BigInt(1);
  return negative ? -cents : cents;
}

/** Which columns hold debits and credits; a report with one money column reads it as the net. */
function moneyColumns(columns: readonly Column[]): { debit: number; credit: number | null } {
  const key = (column: Column): string => {
    const meta = column.MetaData?.find((entry) => String(entry.Name ?? '') === 'ColKey');
    return `${String(column.ColTitle ?? '')} ${String(meta?.Value ?? '')}`.toLowerCase();
  };
  const debit = columns.findIndex((column) => /\bdebit/.test(key(column)));
  const credit = columns.findIndex((column) => /\bcredit/.test(key(column)));
  if (debit > 0 && credit > 0) return { debit, credit };
  const money = columns
    .map((column, index) => ({ column, index }))
    .filter(({ column, index }) => index > 0 && String(column.ColType ?? '') === 'Money');
  if (money.length === 1) return { debit: money[0]!.index, credit: null };
  return { debit: 1, credit: 2 };
}

/** Balance per QuickBooks account id from one TrialBalance answer, debits positive. */
export function readTrialBalance(json: unknown): Map<string, ReportBalance> {
  const report = (json ?? {}) as {
    Columns?: { Column?: readonly Column[] };
    Rows?: { Row?: readonly ReportRow[] };
  };
  const { debit, credit } = moneyColumns(report.Columns?.Column ?? []);
  const out = new Map<string, ReportBalance>();
  const walk = (rows: readonly ReportRow[] | undefined) => {
    for (const row of rows ?? []) {
      if (row.Rows?.Row) walk(row.Rows.Row);
      if (String(row.type ?? '') === 'Section') continue;
      const cols = row.ColData;
      const id = cols?.[0]?.id;
      if (!cols || id === undefined || id === null || String(id) === '') continue;
      const cents =
        reportMoneyToCents(cols[debit]?.value) -
        (credit === null ? BigInt(0) : reportMoneyToCents(cols[credit]?.value));
      const known = out.get(String(id));
      out.set(String(id), {
        name: known?.name ?? String(cols[0]?.value ?? ''),
        cents: (known?.cents ?? BigInt(0)) + cents,
      });
    }
  };
  walk(report.Rows?.Row);
  return out;
}

/** The first day of the fiscal year that holds `date` (YYYY-MM-DD). */
export function fiscalYearStart(date: string, startMonth: number): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const m = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  return `${month >= m ? year : year - 1}-${String(m).padStart(2, '0')}-01`;
}
