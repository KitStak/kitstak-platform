'use client';
import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { withThemeParam } from '@kitstak/ui/theme-handoff';
import { OVERHEAD_SOURCE_NAMES } from '@/lib/ask/overhead';
import type { Period } from '@/lib/ask/period';
import { moneyText } from '@/lib/ask/sentence';
import type { OverheadAnswer } from '@/lib/ask/types';
import { AskPeriodChip } from './ask-period-chip';
import { ACTION_CLASS, Thumbs } from './ask-parts';
import type { AskChanges, AskState } from './use-ask';

export interface OverheadCardProps {
  readonly answer: OverheadAnswer;
  readonly logId: string | null;
  readonly state: AskState;
  readonly onAsk: (question: string, changes?: AskChanges) => void;
}

/** Where the numbers were added up from, in the words of the app they come from. */
const FOOTNOTE: Readonly<Record<OverheadAnswer['source'], string>> = {
  pulse:
    'Added up from the company costs in Pulse for these dates: typed, imported, repeating, and sent over from Ledger. The same numbers as the Pulse Overhead page.',
  ledger:
    'Added up from posted bills, expenses, payroll runs and journal entries in Ledger on accounts in a company cost category. The same numbers as the Ledger Overhead report.',
};

/** The overhead of the whole company: the total big, one sentence, and a line per category. */
export function OverheadCard({ answer, logId, state, onAsk }: OverheadCardProps) {
  const [periodOpen, setPeriodOpen] = useState(false);
  const pickPeriod = (period: Period) => onAsk(state.question ?? '', { ...state.changes, period });
  const shown = answer.lines.filter((line) => line.cents !== 0);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pr-10 text-sm text-fg-secondary">
        <span>Overhead in</span>
        <AskPeriodChip
          period={answer.period}
          open={periodOpen}
          onOpenChange={setPeriodOpen}
          onPick={pickPeriod}
        />
        <span>from {OVERHEAD_SOURCE_NAMES[answer.source]}</span>
      </div>
      {answer.periodNamed ? null : (
        <p className="mt-2 text-xs text-fg-muted">The question named no dates, so this is this month.</p>
      )}

      <p
        data-testid="ask-number"
        className="mt-6 text-6xl leading-none font-semibold tracking-[-0.03em] text-fg tabular-nums sm:text-7xl"
      >
        {moneyText(answer.totalCents)}
      </p>
      <p data-testid="ask-sentence" className="mt-3 max-w-[60ch] text-md text-pretty text-fg">
        {answer.sentence}
      </p>

      {shown.length > 0 ? (
        <table data-testid="ask-evidence" className="mt-6 w-full border-collapse text-left text-sm">
          <caption className="mb-2 text-left text-xs tracking-wide text-fg-muted uppercase">
            By category
          </caption>
          <thead>
            <tr className="border-b border-border-subtle text-xs text-fg-muted">
              <th scope="col" className="py-2 pr-3 font-medium">
                Category
              </th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((line) => (
              <tr key={line.category} className="border-b border-border-subtle last:border-b-0">
                <th scope="row" className="py-2.5 pr-3 font-medium text-fg">
                  {line.label}
                </th>
                <td className="py-2.5 pl-3 text-right text-fg tabular-nums">{moneyText(line.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <a href={withThemeParam(answer.openHref)} data-testid="ask-open" className={ACTION_CLASS}>
          {answer.openLabel}
          <ArrowUpRight aria-hidden className="size-4 text-icon" />
        </a>
        <button type="button" onClick={() => setPeriodOpen(true)} className={ACTION_CLASS}>
          Change date range
        </button>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border-subtle pt-3">
        <p className="max-w-[58ch] text-xs text-fg-muted">{FOOTNOTE[answer.source]} No AI wrote this.</p>
        {logId ? <Thumbs key={logId} logId={logId} /> : null}
      </div>
    </>
  );
}
