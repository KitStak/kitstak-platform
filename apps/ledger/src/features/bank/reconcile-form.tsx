'use client';
/**
 * The reconcile form (SPEC 4.9): the statement's end date and ending balance against two checks from
 * the server, for what is typed (the page reloads its query): the bank lines dealt with since the last
 * finished statement, and the books vs bank (the book balance less what has not cleared yet). Finish
 * only works when both are $0.00. A card's balance is typed as printed (what you owed) and kept as a
 * minus inside Ledger.
 */
import { useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  Input,
  IsoDatePicker,
  Textarea,
  toast,
} from '@/components/ui';
import { reopenReconciliationAction, saveReconciliationAction } from '@/server/actions/bank';
import type { ReconcileView } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { signedLineAmount, directionWords } from './words';

export interface ReconcileFormView {
  readonly accountId: string;
  readonly kind: 'bank' | 'card';
  readonly endDate: string;
  readonly endBalanceCents: string;
  readonly source: ReconcileView['source'];
  readonly figures: ReconcileView['figures'];
  readonly openingDate: string | null;
  readonly reconciledTo: string | null;
}

const ZERO = BigInt(0);
const abs = (value: bigint) => (value < ZERO ? -value : value);

/** A card statement prints what you owe as a plain number; Ledger keeps it below 0. */
function toLedgerBalance(kind: 'bank' | 'card', typed: bigint): bigint {
  return kind === 'card' ? -typed : typed;
}

export function ReconcileForm({
  view,
  canFinish,
}: {
  readonly view: ReconcileFormView;
  readonly canFinish: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const card = view.kind === 'card';
  const [endDate, setEndDate] = useState<string | null>(view.endDate);
  const [balance, setBalance] = useState(
    view.source === 'none' ? '' : centsToInput(toLedgerBalance(view.kind, BigInt(view.endBalanceCents))),
  );
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const typed = parseMoney(balance);
  const ledgerTyped = typed === null ? null : toLedgerBalance(view.kind, typed);
  const shown =
    endDate === view.endDate &&
    ledgerTyped !== null &&
    ledgerTyped.toString() === view.endBalanceCents &&
    view.source !== 'none';
  const f = view.figures;
  const linesDifference = BigInt(f.differenceCents);
  const booksDifference = BigInt(f.books.differenceCents);
  const linesZero = linesDifference === ZERO;
  const booksZero = booksDifference === ZERO;
  const zero = shown && linesZero && booksZero;
  const headline = !linesZero ? linesDifference : booksDifference;

  const recalc = () => {
    if (!endDate || ledgerTyped === null)
      return void toast.error('Type the end date and the ending balance from the statement.');
    start(() =>
      router.replace(
        `${pathname}?endDate=${endDate}&endBalance=${encodeURIComponent(centsToInput(ledgerTyped))}`,
        { scroll: false },
      ),
    );
  };

  const save = (finish: boolean) =>
    start(async () => {
      if (ledgerTyped === null) return void toast.error('Type the ending balance from the statement.');
      const result = await saveReconciliationAction({
        bankAccountId: view.accountId,
        endDate: endDate ?? view.endDate,
        endBalance: centsToInput(ledgerTyped),
        finish,
      });
      setConfirming(false);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(
        finish ? `Reconciled to ${formatIsoDate(endDate ?? view.endDate)}` : 'Saved. Come back to finish it.',
      );
      router.replace(pathname, { scroll: false });
      router.refresh();
    });

  const end = formatIsoDate(endDate ?? view.endDate);
  const startLabel =
    f.start.from === 'reconciled' && f.start.date
      ? `Ending balance of the statement you finished on ${formatIsoDate(f.start.date)}`
      : f.start.date
        ? `Starting balance on ${formatIsoDate(f.start.date)}`
        : 'Starting balance';
  const unclearedIn = BigInt(f.books.unclearedInCents);
  const unclearedOut = BigInt(f.books.unclearedOutCents);
  const notOurs = BigInt(f.books.notOursCents);
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-5">
        <Panel title="Your statement">
          <div className="flex flex-col gap-4">
            {view.source === 'statement' ? (
              <p className="text-sm text-fg-secondary">
                Filled in from the last statement you brought in. Check it against the paper or PDF statement.
              </p>
            ) : null}
            {view.source === 'saved' ? (
              <p className="text-sm text-fg-secondary">
                You saved this one before. Pick up where you left off.
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Statement end date" required>
                {({ inputId, describedBy }) => (
                  <IsoDatePicker
                    id={inputId}
                    aria-describedby={describedBy}
                    value={endDate}
                    onChange={setEndDate}
                    min={view.reconciledTo}
                  />
                )}
              </Field>
              <Field
                label={card ? 'What you owed on the statement' : 'Ending balance on the statement'}
                required
                hint={
                  card
                    ? 'Type it as printed, like 2,905.00. If the card shows a credit, put a minus in front.'
                    : undefined
                }
              >
                {({ inputId, describedBy }) => (
                  <Input
                    id={inputId}
                    aria-describedby={describedBy}
                    value={balance}
                    onChange={(event) => setBalance(event.target.value)}
                    onKeyDown={(event) => event.key === 'Enter' && recalc()}
                    inputMode="decimal"
                    className="tabular-nums"
                    placeholder={card ? '2,905.00' : '12,480.15'}
                    data-testid="reconcile-balance"
                  />
                )}
              </Field>
            </div>
            {!shown ? (
              <Button
                variant="secondary"
                onClick={recalc}
                loading={pending}
                className="self-start"
                data-testid="reconcile-check"
              >
                Show the difference
              </Button>
            ) : null}
            {card ? (
              <p className="text-xs text-fg-muted">
                Below, a card balance shows with a minus because it is money you owe.
              </p>
            ) : null}
          </div>
        </Panel>

        <Panel title="1. The bank lines">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-fg-secondary">
              Every line on this statement must be matched to a record in Ledger (or marked not ours). Then
              the lines add up to the statement.
            </p>
            <dl
              className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm"
              data-testid="reconcile-figures"
            >
              <Row label={startLabel} value={formatCents(f.openingCents)} />
              <Row label="Money in, matched" value={`+${formatCents(f.clearedInCents)}`} />
              <Row label="Money out, matched" value={`-${formatCents(f.clearedOutCents)}`} />
              <Row label="The matched lines add up to" value={formatCents(f.clearedCents)} strong />
              <Row
                label="Ending balance on the statement"
                value={shown ? formatCents(view.endBalanceCents) : 'Type it above'}
              />
              {shown ? (
                <Row
                  label="Difference"
                  value={formatCents(linesDifference)}
                  tone={linesZero ? 'good' : 'warn'}
                  testId="reconcile-lines-difference"
                />
              ) : null}
            </dl>
            {f.waiting.length > 0 ? (
              <section aria-label="Lines still waiting">
                <h3 className="mb-1 text-sm font-semibold text-fg">
                  {f.waiting.length} {f.waiting.length === 1 ? 'line' : 'lines'} through {end} still{' '}
                  {f.waiting.length === 1 ? 'waits' : 'wait'} for a match ({formatCents(f.waitingCents)})
                </h3>
                <ul
                  className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm"
                  data-testid="reconcile-waiting"
                >
                  {f.waiting.slice(0, 20).map((line) => (
                    <li key={line.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-fg">{line.description}</span>
                        <span className="text-xs text-fg-muted">{formatIsoDate(line.postedOn)}</span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums">
                        {signedLineAmount(line.amountCents)}
                        <span className="block text-xs text-fg-muted">
                          {directionWords(line.amountCents)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <ButtonLink
                  href={routes.bankAccount(view.accountId, 'to_match')}
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  testId="reconcile-match-them"
                >
                  Match them
                </ButtonLink>
              </section>
            ) : null}
          </div>
        </Panel>

        <Panel title="2. The books against the bank">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-fg-secondary">
              Ledger&apos;s balance for this account on {end}, less what the bank has not shown yet, must also
              be the statement. This catches a record missing from Ledger or entered wrong.
            </p>
            <dl
              className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm"
              data-testid="reconcile-books"
            >
              <Row label={`Balance in Ledger on ${end}`} value={formatCents(f.books.bookEndCents)} />
              {unclearedOut > ZERO ? (
                <Row
                  label="Plus checks and payments the bank has not taken out yet"
                  value={`+${formatCents(unclearedOut)}`}
                />
              ) : null}
              {unclearedIn > ZERO ? (
                <Row
                  label="Less deposits the bank has not shown yet"
                  value={`-${formatCents(unclearedIn)}`}
                />
              ) : null}
              {notOurs !== ZERO ? (
                <Row
                  label="Bank errors you marked not ours"
                  value={`${notOurs > ZERO ? '+' : '-'}${formatCents(abs(notOurs))}`}
                />
              ) : null}
              <Row label="So the bank should show" value={formatCents(f.books.adjustedCents)} strong />
              <Row
                label="Ending balance on the statement"
                value={shown ? formatCents(view.endBalanceCents) : 'Type it above'}
              />
              {shown ? (
                <Row
                  label="Difference"
                  value={formatCents(booksDifference)}
                  tone={booksZero ? 'good' : 'warn'}
                  testId="reconcile-books-difference"
                />
              ) : null}
            </dl>
            {f.uncleared.length > 0 ? (
              <details
                className="rounded-lg border border-border-subtle text-sm"
                data-testid="reconcile-uncleared"
              >
                <summary className="cursor-pointer px-3 py-2 font-medium text-fg">
                  {f.unclearedCount} {f.unclearedCount === 1 ? 'record' : 'records'} in Ledger the bank has
                  not shown by {end}
                </summary>
                <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                  {f.uncleared.map((row) => (
                    <li key={row.entryId} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-fg">{row.label}</span>
                        <span className="text-xs text-fg-muted">{formatIsoDate(row.date)}</span>
                      </span>
                      <span className="shrink-0 text-right tabular-nums">
                        {signedLineAmount(row.amountCents)}
                        <span className="block text-xs text-fg-muted">{directionWords(row.amountCents)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {f.unclearedCount > f.uncleared.length ? (
                  <p className="border-t border-border-subtle px-3 py-2 text-xs text-fg-muted">
                    And {f.unclearedCount - f.uncleared.length} more. See the general ledger report for this
                    account.
                  </p>
                ) : null}
              </details>
            ) : null}
            {shown && !booksZero && linesZero ? (
              <p className="text-sm text-warning-text" data-testid="reconcile-books-hint">
                Every line is matched, but Ledger and the bank are {formatCents(abs(booksDifference))} apart.
                {view.openingDate
                  ? ` Check that the starting balance on ${formatIsoDate(view.openingDate)} is what the books had that day, and look for a record dated in this statement that is missing from Ledger or has the wrong amount.`
                  : ' Look for a record dated in this statement that is missing from Ledger or has the wrong amount.'}
              </p>
            ) : null}
          </div>
        </Panel>
      </div>
      <div className="lg:sticky lg:top-4 lg:self-start">
        <Panel title="Difference">
          <div className="flex flex-col gap-3" aria-live="polite">
            <p
              className={`text-3xl font-semibold tabular-nums ${!shown ? 'text-fg-muted' : zero ? 'text-success-text' : 'text-warning-text'}`}
              data-testid="reconcile-difference"
            >
              {shown ? formatCents(headline) : 'Not yet'}
            </p>
            <p className="text-sm text-fg-secondary">
              {!shown
                ? 'Type the statement figures and press Show the difference.'
                : zero
                  ? 'The bank lines and the books both agree with your bank to the cent. Finish to lock these lines in.'
                  : !linesZero
                    ? f.waiting.length > 0 && BigInt(f.waitingCents) === linesDifference
                      ? 'The difference is exactly the lines still waiting for a match. Match them, then come back.'
                      : 'Check the ending balance you typed, and match the lines still waiting.'
                    : 'Every line is matched, but the books and the bank disagree. See step 2.'}
            </p>
            {shown ? (
              <ul className="flex flex-col gap-1 text-sm" data-testid="reconcile-checks">
                <li className={linesZero ? 'text-success-text' : 'text-warning-text'}>
                  {linesZero
                    ? 'The bank lines agree.'
                    : `The bank lines are ${formatCents(abs(linesDifference))} off.`}
                </li>
                <li className={booksZero ? 'text-success-text' : 'text-warning-text'}>
                  {booksZero ? 'The books agree.' : `The books are ${formatCents(abs(booksDifference))} off.`}
                </li>
              </ul>
            ) : null}
            {canFinish ? (
              <>
                <Button
                  leadingIcon={<CheckCircle2 aria-hidden />}
                  disabled={!zero}
                  loading={pending && confirming}
                  onClick={() => setConfirming(true)}
                  data-testid="reconcile-finish"
                >
                  Finish
                </Button>
                <Button
                  variant="secondary"
                  disabled={!shown}
                  loading={pending && !confirming}
                  onClick={() => save(false)}
                  data-testid="reconcile-save"
                >
                  Save for later
                </Button>
              </>
            ) : null}
          </div>
        </Panel>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Finish the reconciliation to ${end}?`}
        description={`${f.clearedLineIds.length} lines are locked in at ${formatCents(f.clearedCents)}. They cannot be undone unless an admin reopens it.`}
        confirmLabel="Finish"
        loading={pending}
        onConfirm={() => save(true)}
      />
    </div>
  );
}

function Row({
  label,
  value,
  strong,
  tone,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
  readonly tone?: 'good' | 'warn';
  readonly testId?: string;
}) {
  const color = tone === 'good' ? 'text-success-text' : tone === 'warn' ? 'text-warning-text' : 'text-fg';
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2" data-testid={testId}>
      <dt className={strong || tone ? 'font-medium text-fg' : 'text-fg-secondary'}>{label}</dt>
      <dd className={`shrink-0 tabular-nums ${strong || tone ? 'font-semibold' : ''} ${color}`}>{value}</dd>
    </div>
  );
}

export function ReopenButton({ id, endDate }: { readonly id: string; readonly endDate: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const result = await reopenReconciliationAction({ id, reason });
      if (!result.ok) return void toast.error(result.error.message);
      toast.success('Reopened. Its lines can change again.');
      setOpen(false);
      router.refresh();
    });
  return (
    <>
      <Button variant="ghost" size="sm" leadingIcon={<RotateCcw aria-hidden />} onClick={() => setOpen(true)}>
        Reopen
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm">
          <DialogHeader
            title={`Reopen the reconciliation to ${formatIsoDate(endDate)}?`}
            description="Its lines can be changed again until someone finishes it again. Only while its month is open."
          />
          <DialogBody>
            <Field label="Why" required>
              {({ inputId }) => (
                <Textarea
                  id={inputId}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={2}
                  maxLength={500}
                  placeholder="A deposit was matched to the wrong payment"
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={run} loading={pending} disabled={!reason.trim()}>
              Reopen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
