/**
 * KitStak Ledger inside the CRM, the pure parts (docs/ledger/SPEC.md 9.6): which column is the
 * Ledger balance column, and the words of the item header line. Safe in client components.
 */

/** `settings.source` of a currency column that shows the Ledger balance. */
export const LEDGER_BALANCE_SOURCE = 'ledger_balance';

/** True for the read only "Balance" column on an account board (a currency column fed by Ledger). */
export function isLedgerBalanceColumn(column: {
  readonly type: string;
  readonly settings: unknown;
}): boolean {
  if (column.type !== 'currency') return false;
  const settings = column.settings;
  return (
    typeof settings === 'object' &&
    settings !== null &&
    (settings as { source?: unknown }).source === LEDGER_BALANCE_SOURCE
  );
}

/** The money facts the header line needs. Amounts are whole cents as strings, `null` when hidden. */
export interface LedgerLineInput {
  readonly moneyHidden: boolean;
  readonly balanceCents: string | null;
  readonly openCount: number;
  readonly oldestDaysPastDue: number | null;
}

/** "$12,400" from "1240000". Whole dollars when there are no cents. */
export function formatCents(cents: string | number | bigint): string {
  const value =
    typeof cents === 'bigint' ? cents : BigInt(typeof cents === 'number' ? Math.trunc(cents) : cents);
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const dollars = abs / BigInt(100);
  const rest = abs % BigInt(100);
  const whole = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = rest === BigInt(0) ? `$${whole}` : `$${whole}.${rest.toString().padStart(2, '0')}`;
  return negative ? `(${text})` : text;
}

const days = (count: number): string => (count === 1 ? '1 day past due' : `${count} days past due`);
const invoices = (count: number): string => (count === 1 ? '1 open invoice' : `${count} open invoices`);

/**
 * The item header line. With money: "Owes $12,400 · 34 days past due" (or "Owes $12,400" when
 * nothing is late). Without the right to see money: "34 days past due · 3 open invoices". Null when
 * there is nothing owed and nothing open.
 */
export function ledgerHeadline(input: LedgerLineInput): string | null {
  const late =
    input.oldestDaysPastDue !== null && input.oldestDaysPastDue > 0 ? input.oldestDaysPastDue : null;
  if (input.moneyHidden || input.balanceCents === null) {
    if (input.openCount === 0) return null;
    return late !== null ? `${days(late)} · ${invoices(input.openCount)}` : invoices(input.openCount);
  }
  const balance = BigInt(input.balanceCents);
  if (balance === BigInt(0) && input.openCount === 0) return null;
  if (balance < BigInt(0)) return `In credit ${formatCents(-balance)}`;
  return late !== null ? `Owes ${formatCents(balance)} · ${days(late)}` : `Owes ${formatCents(balance)}`;
}
