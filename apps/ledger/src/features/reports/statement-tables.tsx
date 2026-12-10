/**
 * Profit and loss and balance sheet tables (SPEC 4.13), shared by the reports, the close page and
 * the close pack. Plain markup, so they print. Every amount is tabular, and a total row never
 * depends on color alone.
 */
import Link from 'next/link';
import type { BalanceSheet, ProfitAndLoss, StatementSection } from '@/lib/calc/statements';
import { formatCents } from '@/lib/money';

const cell = 'px-3 py-1.5 text-right tabular-nums';

function amount(cents: string | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return formatCents(cents);
}

function SectionRows({
  section,
  compare,
  drill,
}: {
  readonly section: StatementSection;
  readonly compare?: StatementSection | null;
  readonly drill?: (accountId: string) => string;
}) {
  const prior = new Map(
    (compare?.lines ?? []).map((line) => [line.accountId ?? line.name, line.amountCents]),
  );
  const extra = (compare?.lines ?? []).filter(
    (line) => !section.lines.some((mine) => (mine.accountId ?? mine.name) === (line.accountId ?? line.name)),
  );
  return (
    <>
      <tr>
        <th
          colSpan={compare ? 3 : 2}
          scope="colgroup"
          className="px-3 pt-4 pb-1 text-left text-xs font-semibold tracking-wide text-fg-muted uppercase"
        >
          {section.title}
        </th>
      </tr>
      {section.lines.length === 0 && extra.length === 0 ? (
        <tr>
          <td className="px-3 py-1.5 text-sm text-fg-muted">Nothing yet</td>
          <td className={cell} />
          {compare ? <td className={cell} /> : null}
        </tr>
      ) : null}
      {[...section.lines, ...extra.map((line) => ({ ...line, amountCents: '0' }))].map((line) => (
        <tr key={`${line.accountId ?? line.name}`} className="border-t border-border-subtle">
          <td className="px-3 py-1.5 text-sm text-fg">
            {line.accountId && drill ? (
              <Link href={drill(line.accountId)} className="hover:underline">
                {line.number ? (
                  <span className="mr-1.5 text-fg-muted tabular-nums">{line.number}</span>
                ) : null}
                {line.name}
              </Link>
            ) : (
              <>
                {line.number ? (
                  <span className="mr-1.5 text-fg-muted tabular-nums">{line.number}</span>
                ) : null}
                {line.name}
              </>
            )}
          </td>
          <td className={`${cell} text-sm text-fg`}>{amount(line.amountCents)}</td>
          {compare ? (
            <td className={`${cell} text-sm text-fg-secondary`}>
              {amount(prior.get(line.accountId ?? line.name) ?? '0')}
            </td>
          ) : null}
        </tr>
      ))}
      <tr className="border-t border-border-strong">
        <td className="px-3 py-1.5 text-sm font-semibold text-fg">Total {section.title.toLowerCase()}</td>
        <td className={`${cell} text-sm font-semibold text-fg`}>{amount(section.totalCents)}</td>
        {compare ? (
          <td className={`${cell} text-sm font-semibold text-fg-secondary`}>{amount(compare.totalCents)}</td>
        ) : null}
      </tr>
    </>
  );
}

function ResultRow({
  label,
  cents,
  compare,
  strong,
}: {
  readonly label: string;
  readonly cents: string;
  readonly compare?: string | null;
  readonly strong?: boolean;
}) {
  return (
    <tr className="border-t-2 border-border-strong">
      <th
        scope="row"
        className={`px-3 py-2 text-left ${strong ? 'text-base font-semibold' : 'text-sm font-semibold'} text-fg`}
      >
        {label}
      </th>
      <td
        className={`${cell} ${strong ? 'text-base' : 'text-sm'} font-semibold ${BigInt(cents) < BigInt(0) ? 'text-danger-text' : 'text-fg'}`}
      >
        {amount(cents)}
      </td>
      {compare !== undefined ? (
        <td className={`${cell} text-sm font-semibold text-fg-secondary`}>{amount(compare)}</td>
      ) : null}
    </tr>
  );
}

export function ProfitAndLossTable({
  report,
  compare,
  labels,
  drill,
  testId = 'profit-and-loss',
}: {
  readonly report: ProfitAndLoss;
  readonly compare?: ProfitAndLoss | null;
  readonly labels?: readonly [string, string];
  readonly drill?: (accountId: string) => string;
  readonly testId?: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[320px] border-collapse" data-testid={testId}>
        <thead>
          <tr>
            <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-fg-muted">
              <span className="sr-only">Account</span>
            </th>
            <th scope="col" className="px-3 py-2 text-right text-xs font-semibold text-fg-muted">
              {labels?.[0] ?? 'Amount'}
            </th>
            {compare ? (
              <th scope="col" className="px-3 py-2 text-right text-xs font-semibold text-fg-muted">
                {labels?.[1] ?? 'Before'}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          <SectionRows section={report.income} compare={compare?.income} drill={drill} />
          <SectionRows section={report.costOfService} compare={compare?.costOfService} drill={drill} />
          <ResultRow
            label="Gross profit"
            cents={report.grossProfitCents}
            compare={compare ? compare.grossProfitCents : undefined}
          />
          <SectionRows section={report.expenses} compare={compare?.expenses} drill={drill} />
          <ResultRow
            label="Net profit"
            cents={report.netProfitCents}
            compare={compare ? compare.netProfitCents : undefined}
            strong
          />
        </tbody>
      </table>
    </div>
  );
}

export function BalanceSheetTable({
  report,
  drill,
  testId = 'balance-sheet',
}: {
  readonly report: BalanceSheet;
  readonly drill?: (accountId: string) => string;
  readonly testId?: string;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[320px] border-collapse" data-testid={testId}>
        <tbody>
          <SectionRows section={report.assets} drill={drill} />
          <SectionRows section={report.liabilities} drill={drill} />
          <SectionRows section={report.equity} drill={drill} />
          <ResultRow label="What you owe plus equity" cents={report.liabilitiesAndEquityCents} strong />
        </tbody>
      </table>
    </div>
  );
}
