/**
 * Profit and loss and the balance sheet (docs/ledger/SPEC.md 4.13), pure. Every figure is read
 * from the books: one row per account with its debits and credits for the period (profit and loss)
 * or through the as of date (balance sheet). Income and what you owe count credits minus debits;
 * costs and what you own count debits minus credits, so a contra account (credits and discounts,
 * depreciation to date) simply shows as a negative amount in its section.
 *
 * The balance sheet adds the year's profit as "Current year earnings" and moves earlier years'
 * profit into Retained earnings, so what you own always equals what you owe plus equity.
 */
import type { Cents } from '@/lib/money';
import type { AccountType } from '@/lib/ledger-enums';

const ZERO = BigInt(0);

export interface AccountAmounts {
  readonly accountId: string;
  readonly number: string;
  readonly name: string;
  readonly type: AccountType;
  readonly subtype: string;
  readonly systemKey: string | null;
  readonly debitCents: Cents;
  readonly creditCents: Cents;
}

export interface StatementLine {
  readonly accountId: string | null;
  readonly number: string;
  readonly name: string;
  readonly amountCents: string;
}

export interface StatementSection {
  readonly key: string;
  readonly title: string;
  readonly lines: readonly StatementLine[];
  readonly totalCents: string;
}

const natural = (row: AccountAmounts): Cents =>
  row.type === 'asset' || row.type === 'expense'
    ? row.debitCents - row.creditCents
    : row.creditCents - row.debitCents;

function section(
  key: string,
  title: string,
  rows: readonly AccountAmounts[],
  extra: readonly StatementLine[] = [],
): StatementSection {
  const lines: StatementLine[] = rows
    .map((row) => ({ accountId: row.accountId, number: row.number, name: row.name, amount: natural(row) }))
    .filter((line) => line.amount !== ZERO)
    .sort((a, b) => a.number.localeCompare(b.number))
    .map((line) => ({
      accountId: line.accountId,
      number: line.number,
      name: line.name,
      amountCents: line.amount.toString(),
    }));
  const all = [...lines, ...extra];
  const total = all.reduce((sum, line) => sum + BigInt(line.amountCents), ZERO);
  return { key, title, lines: all, totalCents: total.toString() };
}

export interface ProfitAndLoss {
  readonly from: string;
  readonly to: string;
  readonly income: StatementSection;
  readonly costOfService: StatementSection;
  readonly expenses: StatementSection;
  readonly grossProfitCents: string;
  readonly netProfitCents: string;
}

export function buildProfitAndLoss(from: string, to: string, rows: readonly AccountAmounts[]): ProfitAndLoss {
  const income = section(
    'income',
    'Income',
    rows.filter((row) => row.type === 'revenue'),
  );
  const costOfService = section(
    'cost_of_service',
    'Cost of service',
    rows.filter((row) => row.type === 'expense' && row.subtype === 'cost_of_service'),
  );
  const expenses = section(
    'expenses',
    'Expenses',
    rows.filter((row) => row.type === 'expense' && row.subtype !== 'cost_of_service'),
  );
  const gross = BigInt(income.totalCents) - BigInt(costOfService.totalCents);
  const net = gross - BigInt(expenses.totalCents);
  return {
    from,
    to,
    income,
    costOfService,
    expenses,
    grossProfitCents: gross.toString(),
    netProfitCents: net.toString(),
  };
}

export interface BalanceSheet {
  readonly asOf: string;
  readonly assets: StatementSection;
  readonly liabilities: StatementSection;
  readonly equity: StatementSection;
  readonly currentYearEarningsCents: string;
  readonly liabilitiesAndEquityCents: string;
  readonly balanced: boolean;
}

/**
 * `rows` are the balance sheet accounts through `asOf`. `priorEarnings` is the profit of every year
 * before the fiscal year of `asOf`; `currentEarnings` the profit from the fiscal year start to `asOf`.
 */
export function buildBalanceSheet(
  asOf: string,
  rows: readonly AccountAmounts[],
  earnings: { readonly priorCents: Cents; readonly currentCents: Cents },
): BalanceSheet {
  const assets = section(
    'assets',
    'What you own',
    rows.filter((row) => row.type === 'asset'),
  );
  const liabilities = section(
    'liabilities',
    'What you owe',
    rows.filter((row) => row.type === 'liability'),
  );
  const equityRows = rows.filter((row) => row.type === 'equity');
  const retained = equityRows.find((row) => row.systemKey === 'retained_earnings');
  const withPrior: AccountAmounts[] = equityRows.map((row) =>
    row === retained ? { ...row, creditCents: row.creditCents + earnings.priorCents } : row,
  );
  const extra: StatementLine[] = [];
  if (!retained && earnings.priorCents !== ZERO)
    extra.push({
      accountId: null,
      number: '',
      name: 'Retained earnings',
      amountCents: earnings.priorCents.toString(),
    });
  extra.push({
    accountId: null,
    number: '',
    name: 'Current year earnings',
    amountCents: earnings.currentCents.toString(),
  });
  const equity = section('equity', 'Equity', withPrior, extra);
  const right = BigInt(liabilities.totalCents) + BigInt(equity.totalCents);
  return {
    asOf,
    assets,
    liabilities,
    equity,
    currentYearEarningsCents: earnings.currentCents.toString(),
    liabilitiesAndEquityCents: right.toString(),
    balanced: right === BigInt(assets.totalCents),
  };
}

/** The first day of the fiscal year a date falls in, given the month the year starts (1 to 12). */
export function fiscalYearStart(date: string, startMonth: number): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const start = Math.min(Math.max(Math.trunc(startMonth) || 1, 1), 12);
  const y = month >= start ? year : year - 1;
  return `${y}-${String(start).padStart(2, '0')}-01`;
}

/** The period before `from`..`to` of the same number of whole months (for Compare). */
export function priorPeriod(from: string, to: string): { readonly from: string; readonly to: string } {
  const months =
    (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
    (Number(to.slice(5, 7)) - Number(from.slice(5, 7))) +
    1;
  const fromYear = Number(from.slice(0, 4));
  const fromIndex = Number(from.slice(5, 7)) - 1 - months;
  const y = fromYear + Math.floor(fromIndex / 12);
  const m = ((fromIndex % 12) + 12) % 12;
  const priorFrom = `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, 0));
  const priorTo = `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}-${String(end.getUTCDate()).padStart(2, '0')}`;
  return { from: priorFrom, to: priorTo };
}
