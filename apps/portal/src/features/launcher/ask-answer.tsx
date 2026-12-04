'use client';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, ThumbsDown, ThumbsUp, UserRound, X } from 'lucide-react';
import { withThemeParam } from '@kitstak/ui/theme-handoff';
import { formatPeriod, type Period } from '@/lib/ask/period';
import { marginText, moneyText } from '@/lib/ask/sentence';
import type { AskChoice, AskEvidenceRow, ProfitAnswer } from '@/lib/ask/types';
import { cn } from '@/components/ui';
import { AskPeriodChip, CHIP_CLASS } from './ask-period-chip';
import { sendAskFeedback, type AskChanges, type AskState } from './use-ask';

export interface AskAnswerProps {
  readonly state: AskState;
  readonly onAsk: (question: string, changes?: AskChanges) => void;
  /** Also what Esc in the box does. */
  readonly onClose: () => void;
}

const ACTION_CLASS = cn(
  'inline-flex h-9 items-center gap-1.5 rounded-full border border-border-default bg-panel px-4 text-sm font-medium text-fg',
  'transition-colors duration-[var(--duration-fast)] hover:border-border-strong hover:bg-hover',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-11',
);

/** Red for a loss, the plain text colour otherwise: colour says only what the minus sign already says. */
function tone(cents: number): string {
  return cents < 0 ? 'text-danger-text' : 'text-fg';
}

function Stat({ label, value, className }: { readonly label: string; readonly value: string; readonly className?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs tracking-wide text-fg-muted uppercase">{label}</dt>
      <dd className={cn('mt-0.5 text-base font-semibold tabular-nums sm:text-lg', className ?? 'text-fg')}>{value}</dd>
    </div>
  );
}

function EvidenceTable({ answer }: { readonly answer: ProfitAnswer }) {
  if (answer.rows.length === 0) return null;
  return (
    <div className="mt-6">
      <table data-testid="ask-evidence" className="w-full border-collapse text-left text-sm">
        <caption className="mb-2 text-left text-xs tracking-wide text-fg-muted uppercase">
          {answer.rowsOf === 'jobs' ? 'Jobs behind this number' : 'Customers behind this number'}
        </caption>
        <thead>
          <tr className="border-b border-border-subtle text-xs text-fg-muted">
            <th scope="col" className="py-2 pr-3 font-medium">
              {answer.rowsOf === 'jobs' ? 'Job' : 'Customer'}
            </th>
            <th scope="col" className="hidden px-3 py-2 text-right font-medium sm:table-cell">
              Revenue
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Profit
            </th>
            <th scope="col" className="py-2 pl-3 text-right font-medium">
              Margin
            </th>
          </tr>
        </thead>
        <tbody>
          {answer.rows.map((row) => (
            <EvidenceLine key={row.id} row={row} />
          ))}
        </tbody>
      </table>
      {answer.moreRows > 0 ? (
        <p className="mt-2 text-xs text-fg-muted">
          And {answer.moreRows} more. They are in the totals above, and in Pulse.
        </p>
      ) : null}
    </div>
  );
}

function EvidenceLine({ row }: { readonly row: AskEvidenceRow }) {
  return (
    <tr className="border-b border-border-subtle last:border-b-0">
      <th scope="row" className="w-full max-w-0 py-2.5 pr-3 font-normal">
        {row.href ? (
          <a
            href={withThemeParam(row.href)}
            target="_blank"
            rel="noopener"
            className="block truncate font-medium text-fg underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {row.title}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <span className="block truncate text-fg-secondary">{row.title}</span>
        )}
        {row.subtitle ? <span className="block truncate text-xs text-fg-muted">{row.subtitle}</span> : null}
      </th>
      <td className="hidden px-3 py-2.5 text-right text-fg-secondary tabular-nums sm:table-cell">{moneyText(row.revenueCents)}</td>
      <td className={cn('px-3 py-2.5 text-right tabular-nums', tone(row.profitCents))}>{moneyText(row.profitCents)}</td>
      <td className={cn('py-2.5 pl-3 text-right tabular-nums', tone(row.profitCents))}>{marginText(row.marginBp)}</td>
    </tr>
  );
}

/** Thumbs under an answer. One press, then a word of thanks in its place. */
function Thumbs({ logId }: { readonly logId: string }) {
  const [sent, setSent] = useState<boolean | null>(null);
  const send = (helpful: boolean) => {
    setSent(helpful);
    sendAskFeedback(logId, helpful);
  };
  if (sent !== null) {
    return (
      <span role="status" className="text-xs text-fg-muted">
        {sent ? 'Thanks.' : 'Thanks. This one is noted for a fix.'}
      </span>
    );
  }
  const button = 'flex size-8 items-center justify-center rounded-full text-icon transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:size-11';
  return (
    <span className="flex items-center gap-1">
      <span className="mr-1 text-xs text-fg-muted">Right answer?</span>
      <button type="button" aria-label="Yes, this answer is right" data-testid="ask-thumb-up" onClick={() => send(true)} className={button}>
        <ThumbsUp aria-hidden className="size-4" />
      </button>
      <button type="button" aria-label="No, this answer is wrong" data-testid="ask-thumb-down" onClick={() => send(false)} className={button}>
        <ThumbsDown aria-hidden className="size-4" />
      </button>
    </span>
  );
}

/** The customer of an answer as a chip. Pressing it turns it into a field to type another name in. */
function CustomerChip({ name, onRename }: { readonly name: string | null; readonly onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name ?? '');
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setEditing(false);
    if (value.trim() !== (name ?? '')) onRename(value.trim());
  };
  if (!editing) {
    return (
      <button type="button" data-testid="ask-customer-chip" onClick={() => setEditing(true)} className={CHIP_CLASS}>
        <UserRound aria-hidden className="size-3.5 text-icon" />
        {name ?? 'All customers'}
      </button>
    );
  }
  return (
    <form onSubmit={onSubmit} className="inline-flex">
      <label className="sr-only" htmlFor="ask-customer">
        Customer. Leave empty for all customers.
      </label>
      <input
        id="ask-customer"
        autoFocus
        value={value}
        maxLength={60}
        placeholder="All customers"
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setEditing(false);
        }}
        className="h-8 w-44 rounded-full border border-border-strong bg-panel px-3 text-sm text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-10"
      />
    </form>
  );
}

function ProfitCard({ answer, logId, state, onAsk }: { readonly answer: ProfitAnswer; readonly logId: string | null } & Pick<AskAnswerProps, 'state' | 'onAsk'>) {
  const [periodOpen, setPeriodOpen] = useState(false);
  const question = state.question ?? '';
  const margin = answer.focus === 'margin';
  const pickPeriod = (period: Period) => onAsk(question, { ...state.changes, period });
  // A new name is a new question: the same number, the same period, about someone else.
  const rename = (name: string) => onAsk(`${answer.focus} ${name}`.trim(), { period: answer.period });

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pr-10 text-sm text-fg-secondary">
        <span>{margin ? 'Margin' : 'Profit'} for</span>
        <CustomerChip key={answer.subject?.id ?? 'all'} name={answer.subject?.name ?? null} onRename={rename} />
        <span>in</span>
        <AskPeriodChip period={answer.period} open={periodOpen} onOpenChange={setPeriodOpen} onPick={pickPeriod} />
      </div>
      {answer.periodNamed ? null : <p className="mt-2 text-xs text-fg-muted">The question named no dates, so this is this month.</p>}

      <p
        data-testid="ask-number"
        className={cn('mt-6 text-6xl leading-none font-semibold tracking-[-0.03em] tabular-nums sm:text-7xl', tone(answer.profitCents))}
      >
        {margin ? marginText(answer.marginBp) : moneyText(answer.profitCents)}
      </p>
      <p data-testid="ask-sentence" className="mt-3 max-w-[60ch] text-md text-pretty text-fg">
        {answer.sentence}
      </p>

      <dl className="mt-6 grid grid-cols-3 gap-2 border-y border-border-subtle py-4">
        <Stat label="Revenue" value={moneyText(answer.revenueCents)} />
        <Stat label="Cost" value={moneyText(answer.costCents)} />
        {margin ? (
          <Stat label="Profit" value={moneyText(answer.profitCents)} className={tone(answer.profitCents)} />
        ) : (
          <Stat label="Margin" value={marginText(answer.marginBp)} className={tone(answer.profitCents)} />
        )}
      </dl>

      <EvidenceTable answer={answer} />

      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <a href={withThemeParam(answer.openHref)} target="_blank" rel="noopener" data-testid="ask-open" className={ACTION_CLASS}>
          {answer.openLabel}
          <ArrowUpRight aria-hidden className="size-4 text-icon" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
        <button type="button" onClick={() => setPeriodOpen(true)} className={ACTION_CLASS}>
          Change date range
        </button>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border-subtle pt-3">
        <p className="max-w-[58ch] text-xs text-fg-muted">
          Added up from what your team logged in Pulse for these dates: production, costs and revenue. The same numbers as the Pulse Profit page. No AI wrote
          this.
        </p>
        {logId ? <Thumbs key={logId} logId={logId} /> : null}
      </div>
    </>
  );
}

function Choices({ choices, onPick }: { readonly choices: readonly AskChoice[]; readonly onPick: (choice: AskChoice) => void }) {
  return (
    <ul className="mt-4 flex flex-col gap-1.5">
      {choices.map((choice) => (
        <li key={choice.id}>
          <button
            type="button"
            data-testid="ask-choice"
            onClick={() => onPick(choice)}
            className={cn(
              'flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border border-border-subtle px-4 py-2 text-left',
              'transition-colors hover:border-border-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
            )}
          >
            <span className="truncate text-sm font-medium text-fg">{choice.name}</span>
            {choice.detail ? <span className="shrink-0 text-xs text-fg-muted">{choice.detail}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Message({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <>
      <p className="pr-10 text-lg font-semibold text-fg">{title}</p>
      {children}
    </>
  );
}

function body({ state, onAsk }: AskAnswerProps): ReactNode {
  const { response } = state;
  const question = state.question ?? '';
  if (response === null) return <p className="text-md text-fg-secondary">Working it out…</p>;
  if (!response.ok) return <Message title={response.error} />;
  switch (response.status) {
    case 'answer':
      return <ProfitCard answer={response.answer} logId={response.logId} state={state} onAsk={onAsk} />;
    case 'ambiguous':
      return (
        <Message title="Did you mean">
          <p className="mt-1 text-sm text-fg-secondary">
            More than one customer matches “{response.entityText}”. Pick one for {formatPeriod(response.period)}.
          </p>
          <Choices choices={response.choices} onPick={(choice) => onAsk(question, { ...state.changes, clientId: choice.id })} />
        </Message>
      );
    case 'not_found':
      return (
        <Message title={`No customer in Pulse matches “${response.entityText}”.`}>
          <p className="mt-1 text-sm text-fg-secondary">Check the spelling, or ask without a name for the whole company.</p>
        </Message>
      );
    case 'no_access':
      return <Message title={response.message} />;
    case 'unknown':
      return (
        <Message title="The box cannot answer that one yet.">
          <p className="mt-1 text-sm text-fg-secondary">It is noted, so it can be taught. Today it answers profit and margin questions, like these:</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {response.examples.map((example) => (
              <button key={example} type="button" onClick={() => onAsk(example)} className={ACTION_CLASS}>
                {example}
              </button>
            ))}
          </div>
        </Message>
      );
  }
}

/** The answer in one line, for a screen reader. */
function announcement(state: AskState): string {
  const { response } = state;
  if (state.status === 'loading' || response === null) return 'Working it out.';
  if (!response.ok) return response.error;
  switch (response.status) {
    case 'answer':
      return response.answer.sentence;
    case 'ambiguous':
      return `More than one customer matches ${response.entityText}. Pick one.`;
    case 'not_found':
      return `No customer in Pulse matches ${response.entityText}.`;
    case 'no_access':
      return response.message;
    case 'unknown':
      return 'The box cannot answer that one yet.';
  }
}

/**
 * The answer to a question, on the home page under the search box. It restates the question with
 * the customer and the period as chips that can be changed, shows the number big with one sentence,
 * the records it was added up from, and where to see the same in the app.
 */
export function AskAnswer(props: AskAnswerProps) {
  const { state, onClose } = props;
  if (state.status === 'idle') return null;
  return (
    <section
      aria-label="Answer"
      aria-busy={state.status === 'loading'}
      data-testid="ask-answer"
      data-status={state.response?.ok ? state.response.status : state.response ? 'error' : 'loading'}
      className={cn(
        'relative mt-6 w-full max-w-[760px] rounded-3xl border border-border-default bg-panel p-6 text-left shadow-md sm:p-8',
        'transition-opacity duration-[var(--duration-fast)]',
        state.status === 'loading' && state.response !== null && 'opacity-60',
      )}
    >
      <button
        type="button"
        aria-label="Close the answer"
        onClick={onClose}
        className="absolute top-4 right-4 flex size-9 items-center justify-center rounded-full text-icon transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
      >
        <X aria-hidden className="size-4" />
      </button>
      {/* Read out: the one line that is the answer, not the whole card each time it changes. */}
      <p role="status" className="sr-only">
        {announcement(state)}
      </p>
      <div>{body(props)}</div>
    </section>
  );
}
