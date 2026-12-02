'use client';
/**
 * The reconcile form (SPEC 4.9): the statement's end date and ending balance against Ledger's
 * cleared balance. The figures come from the server for what is typed (the page reloads its query),
 * and Finish only works at a $0.00 difference.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import { Panel } from '@/components/layout/page';
import { Button, ConfirmDialog, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, Field, Input, IsoDatePicker, Textarea, toast } from '@/components/ui';
import { reopenReconciliationAction, saveReconciliationAction } from '@/server/actions/bank';
import type { ReconcileView } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents, parseMoney } from '@/lib/money';
import { routes } from '@/lib/routes';
import { lineAmount, directionWords } from './words';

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

export function ReconcileForm({ view, canFinish }: { readonly view: ReconcileFormView; readonly canFinish: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [endDate, setEndDate] = useState<string | null>(view.endDate);
  const [balance, setBalance] = useState(view.source === 'none' ? '' : centsToInput(view.endBalanceCents));
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const typed = parseMoney(balance);
  const shown = endDate === view.endDate && typed !== null && typed.toString() === view.endBalanceCents && view.source !== 'none';
  const difference = BigInt(view.figures.differenceCents);
  const zero = shown && difference === BigInt(0);

  const recalc = () => {
    if (!endDate || typed === null) return void toast.error('Type the end date and the ending balance from the statement.');
    start(() => router.replace(`${pathname}?endDate=${endDate}&endBalance=${encodeURIComponent(centsToInput(typed))}`, { scroll: false }));
  };

  const save = (finish: boolean) =>
    start(async () => {
      const result = await saveReconciliationAction({ bankAccountId: view.accountId, endDate: endDate ?? view.endDate, endBalance: balance, finish });
      setConfirming(false);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(finish ? `Reconciled to ${formatIsoDate(endDate ?? view.endDate)}` : 'Saved. Come back to finish it.');
      router.replace(pathname, { scroll: false });
      router.refresh();
    });

  const f = view.figures;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <Panel title="Your statement">
        <div className="flex flex-col gap-4">
          {view.source === 'statement' ? <p className="text-sm text-fg-secondary">Filled in from the last statement you brought in. Check it against the paper or PDF statement.</p> : null}
          {view.source === 'saved' ? <p className="text-sm text-fg-secondary">You saved this one before. Pick up where you left off.</p> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Statement end date" required>
              {({ inputId, describedBy }) => <IsoDatePicker id={inputId} aria-describedby={describedBy} value={endDate} onChange={setEndDate} min={view.reconciledTo} />}
            </Field>
            <Field label="Ending balance on the statement" required hint={view.kind === 'card' ? 'What you owed, as a negative amount.' : undefined}>
              {({ inputId, describedBy }) => (
                <Input
                  id={inputId}
                  aria-describedby={describedBy}
                  value={balance}
                  onChange={(event) => setBalance(event.target.value)}
                  onKeyDown={(event) => event.key === 'Enter' && recalc()}
                  inputMode="decimal"
                  className="tabular-nums"
                  placeholder="12,480.15"
                  data-testid="reconcile-balance"
                />
              )}
            </Field>
          </div>
          {!shown ? (
            <Button variant="secondary" onClick={recalc} loading={pending} className="self-start" data-testid="reconcile-check">
              Show the difference
            </Button>
          ) : null}
          <dl className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm" data-testid="reconcile-figures">
            <Row label={view.openingDate ? `Starting balance on ${formatIsoDate(view.openingDate)}` : 'Starting balance'} value={formatCents(f.openingCents)} />
            <Row label="Money in, matched" value={`+${formatCents(f.clearedInCents)}`} />
            <Row label="Money out, matched" value={`-${formatCents(f.clearedOutCents)}`} />
            <Row label="Cleared balance in Ledger" value={formatCents(f.clearedCents)} strong />
            <Row label="Ending balance on the statement" value={shown ? formatCents(view.endBalanceCents) : 'Type it above'} />
          </dl>
          {f.waiting.length > 0 ? (
            <section aria-label="Lines still waiting">
              <h3 className="mb-1 text-sm font-semibold text-fg">
                {f.waiting.length} {f.waiting.length === 1 ? 'line' : 'lines'} through {formatIsoDate(endDate ?? view.endDate)} still {f.waiting.length === 1 ? 'waits' : 'wait'} for a match ({formatCents(f.waitingCents)})
              </h3>
              <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm" data-testid="reconcile-waiting">
                {f.waiting.slice(0, 20).map((line) => (
                  <li key={line.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-fg">{line.description}</span>
                      <span className="text-xs text-fg-muted">{formatIsoDate(line.postedOn)}</span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      {lineAmount(line.amountCents)}
                      <span className="block text-xs text-fg-muted">{directionWords(line.amountCents)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <Link href={routes.bankAccount(view.accountId, 'to_match')} className="mt-2 inline-block text-sm font-medium text-fg-link hover:underline">
                Match them
              </Link>
            </section>
          ) : null}
        </div>
      </Panel>
      <div className="lg:sticky lg:top-4 lg:self-start">
        <Panel title="Difference">
          <div className="flex flex-col gap-3" aria-live="polite">
            <p className={`text-3xl font-semibold tabular-nums ${!shown ? 'text-fg-muted' : zero ? 'text-success-text' : 'text-warning-text'}`} data-testid="reconcile-difference">
              {shown ? formatCents(difference) : 'Not yet'}
            </p>
            <p className="text-sm text-fg-secondary">
              {!shown
                ? 'Type the statement figures and press Show the difference.'
                : zero
                  ? 'Ledger agrees with your bank to the cent. Finish to lock these lines in.'
                  : f.waiting.length > 0 && BigInt(f.waitingCents) === difference
                    ? 'The difference is exactly the lines still waiting for a match. Match them, then come back.'
                    : 'Check the ending balance you typed, and match the lines still waiting.'}
            </p>
            {canFinish ? (
              <>
                <Button leadingIcon={<CheckCircle2 aria-hidden />} disabled={!zero} loading={pending && confirming} onClick={() => setConfirming(true)} data-testid="reconcile-finish">
                  Finish
                </Button>
                <Button variant="secondary" disabled={!shown} loading={pending && !confirming} onClick={() => save(false)} data-testid="reconcile-save">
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
        title={`Finish the reconciliation to ${formatIsoDate(endDate ?? view.endDate)}?`}
        description={`${f.clearedLineIds.length} lines are locked in at ${formatCents(f.clearedCents)}. They cannot be undone unless an admin reopens it.`}
        confirmLabel="Finish"
        loading={pending}
        onConfirm={() => save(true)}
      />
    </div>
  );
}

function Row({ label, value, strong }: { readonly label: string; readonly value: string; readonly strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <dt className={strong ? 'font-medium text-fg' : 'text-fg-secondary'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold text-fg' : 'text-fg'}`}>{value}</dd>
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
          <DialogHeader title={`Reopen the reconciliation to ${formatIsoDate(endDate)}?`} description="Its lines can be changed again until someone finishes it again. Only while its month is open." />
          <DialogBody>
            <Field label="Why" required>
              {({ inputId }) => <Textarea id={inputId} value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} placeholder="A deposit was matched to the wrong payment" />}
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
