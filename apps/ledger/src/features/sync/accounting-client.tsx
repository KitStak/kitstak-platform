'use client';
/**
 * The interactive parts of Settings, Accounting tool (docs/ledger/SPEC.md 8): Send now, Check
 * QuickBooks for changes, Pause, Disconnect, Send again (one record, a month, everything), the two
 * conflict choices, Bring into Ledger and Ignore, the totals check per month, the start date and tax
 * approach, and Start fresh. Every write goes through a server action; the page refreshes after it.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2, CloudUpload, Pause, Play, RefreshCw, Unplug, XCircle } from 'lucide-react';
import { BrandLoader } from '@/components/ledger/brand-loader';
import {
  Badge,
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
  Select,
  Textarea,
  toast,
} from '@/components/ui';
import {
  bringInAction,
  checkChangesAction,
  checkParityAction,
  disconnectAction,
  dropPendingCompanyAction,
  ignoreRemoteAction,
  resolveConflictAction,
  saveSyncSettingsAction,
  sendAgainAction,
  sendAgainRangeAction,
  sendNowAction,
  setPausedAction,
  startFreshAction,
} from '@/server/actions/sync';
import type { ParityLine, ParityReport } from '@/server/domain/sync-parity';
import { formatCents } from '@/lib/money';
import { formatIsoDate } from '@/lib/dates';

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = <T,>(
    fn: () => Promise<{ ok: true; data: T } | { ok: false; error: { message: string } }>,
    done?: (data: T) => string | null,
  ) =>
    start(async () => {
      const result = await fn();
      if (!result.ok) return void toast.error(result.error.message);
      const message = done?.(result.data);
      if (message) toast.success(message);
      router.refresh();
    });
  return { pending, run };
}

/* ------------------------------------------------------------------ toolbar */

export function SyncToolbar({
  status,
  canManage,
  mapped,
}: {
  readonly status: string;
  readonly canManage: boolean;
  readonly mapped: boolean;
}) {
  const { pending, run } = useAct();
  const [confirm, setConfirm] = useState(false);
  if (!canManage) return null;
  const live = status === 'connected';
  return (
    <div className="flex flex-wrap gap-2" data-testid="sync-toolbar">
      <Button
        leadingIcon={<CloudUpload aria-hidden />}
        disabled={!live || !mapped}
        loading={pending}
        onClick={() =>
          run(sendNowAction, (data) =>
            data.reason && !data.ran
              ? data.reason
              : data.pushed + data.voided > 0
                ? `${plural(data.pushed + data.voided, 'record', 'records')} sent to QuickBooks`
                : data.failed + data.parked > 0
                  ? 'Some records did not go through. See Problems.'
                  : 'Nothing was waiting',
          )
        }
        data-testid="sync-send-now"
      >
        Send now
      </Button>
      <Button
        variant="secondary"
        leadingIcon={<RefreshCw aria-hidden />}
        disabled={!live || !mapped || pending}
        onClick={() =>
          run(checkChangesAction, (data) =>
            data.conflicts + data.madeInRemote === 0
              ? 'Nothing new in QuickBooks'
              : `${plural(data.conflicts, 'change', 'changes')} to decide, ${plural(data.madeInRemote, 'record', 'records')} made there`,
          )
        }
        data-testid="sync-check-changes"
      >
        Check QuickBooks for changes
      </Button>
      {status === 'connected' || status === 'paused' ? (
        <Button
          variant="secondary"
          leadingIcon={live ? <Pause aria-hidden /> : <Play aria-hidden />}
          disabled={pending}
          onClick={() =>
            run(
              () => setPausedAction({ paused: live }),
              () => (live ? 'Sending is paused. Records still wait in line.' : 'Sending again'),
            )
          }
          data-testid="sync-pause"
        >
          {live ? 'Pause sending' : 'Start sending again'}
        </Button>
      ) : null}
      <Button
        variant="danger-ghost"
        leadingIcon={<Unplug aria-hidden />}
        disabled={pending}
        onClick={() => setConfirm(true)}
        data-testid="sync-disconnect"
      >
        Disconnect
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        destructive
        title="Disconnect QuickBooks?"
        description="Ledger stops sending and forgets the sign in. Your matches stay, so connecting the same company later picks up where it left off. Nothing is removed from QuickBooks."
        confirmLabel="Disconnect"
        loading={pending}
        onConfirm={() => {
          setConfirm(false);
          run(disconnectAction, () => 'QuickBooks is disconnected');
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ send again */

export function SendAgainButton({
  localType,
  localId,
  label,
}: {
  readonly localType: string;
  readonly localId: string;
  readonly label: string;
}) {
  const { pending, run } = useAct();
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        run(
          () => sendAgainAction({ localType, localId }),
          () => `${label} is in line to go again`,
        )
      }
      data-testid="sync-send-again"
    >
      Send again
    </Button>
  );
}

export function SendAgainRange({
  months,
  startDate,
}: {
  readonly months: readonly string[];
  readonly startDate: string | null;
}) {
  const { pending, run } = useAct();
  const [month, setMonth] = useState(months[0] ?? '');
  return (
    <div className="flex flex-col gap-3" data-testid="sync-resend-range">
      <p className="text-sm text-fg-secondary">
        Ledger sends each record again using what QuickBooks already has, so nothing is made twice and
        unchanged records are skipped. Use it after fixing a match.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-48">
          <Select
            value={month}
            onValueChange={setMonth}
            options={months.map((value) => ({ value, label: monthWords(value) }))}
            aria-label="Month to send again"
          />
        </div>
        <Button
          variant="secondary"
          disabled={!month}
          loading={pending}
          onClick={() =>
            run(
              () => sendAgainRangeAction({ month }),
              (n) => `${plural(n, 'record', 'records')} of ${monthWords(month)} in line`,
            )
          }
          data-testid="sync-resend-month"
        >
          Send this month again
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() =>
            run(
              () => sendAgainRangeAction({ month: null }),
              (n) => `${plural(n, 'record', 'records')} in line`,
            )
          }
          data-testid="sync-resend-all"
        >
          Send everything since {startDate ? formatIsoDate(startDate) : 'the start date'} again
        </Button>
      </div>
    </div>
  );
}

function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}

export function monthWords(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/* ------------------------------------------------------------------ conflicts */

export function ConflictActions({
  id,
  label,
  deleted,
}: {
  readonly id: string;
  readonly label: string;
  readonly deleted: boolean;
}) {
  const { pending, run } = useAct();
  const [keep, setKeep] = useState(false);
  const [note, setNote] = useState('');
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        loading={pending}
        onClick={() =>
          run(
            () => resolveConflictAction({ id, choice: 'send_ledger', note: null }),
            () => `Ledger's version of ${label} goes to QuickBooks next`,
          )
        }
        data-testid="conflict-send-ledger"
      >
        {deleted ? "Make it again from Ledger's version" : "Send Ledger's version"}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() => setKeep(true)}
        data-testid="conflict-keep-remote"
      >
        Keep QuickBooks and stop syncing this one
      </Button>
      <Dialog open={keep} onOpenChange={setKeep}>
        <DialogContent size="sm">
          <DialogHeader
            title={`Keep QuickBooks for ${label}?`}
            description="Ledger stops sending this record. It is listed under Kept as it is in QuickBooks and on the close checklist, so your accountant sees it."
          />
          <DialogBody>
            <Field label="Why (optional)" hint="For example: our accountant fixed the date there.">
              {({ inputId }) => (
                <Textarea
                  id={inputId}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={3}
                  maxLength={500}
                />
              )}
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setKeep(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() => {
                setKeep(false);
                run(
                  () => resolveConflictAction({ id, choice: 'keep_remote', note: note.trim() || null }),
                  () => `${label} stays as it is in QuickBooks`,
                );
              }}
              data-testid="conflict-keep-confirm"
            >
              Keep QuickBooks
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ made in QuickBooks */

export function MadeActions({ id, label }: { readonly id: string; readonly label: string }) {
  const router = useRouter();
  const { pending, run } = useAct();
  const [bringing, start] = useTransition();
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        loading={bringing}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await bringInAction({ id });
            if (!result.ok) return void toast.error(result.error.message);
            toast.success(`${label} is in Ledger now`);
            const href = {
              invoice: `/invoices/${result.data.localId}`,
              bill: `/bills/${result.data.localId}`,
              payment: `/payments/${result.data.localId}`,
              expense: `/expenses/${result.data.localId}`,
            }[result.data.localType];
            if (href) router.push(href);
            else router.refresh();
          })
        }
        data-testid="made-bring-in"
      >
        Bring into Ledger
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={bringing}
        loading={pending}
        onClick={() =>
          run(
            () => ignoreRemoteAction({ id }),
            () => `${label} is ignored`,
          )
        }
        data-testid="made-ignore"
      >
        Ignore
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ totals check */

export interface MonthView {
  readonly month: string;
  readonly waiting: number;
  readonly failed: number;
  readonly sent: number;
  readonly parity: {
    readonly checkedAt: string;
    readonly matches: boolean;
    readonly differences: readonly ParityLine[];
    readonly error: string | null;
    readonly stale: boolean;
  } | null;
}

function ParityStatus({ parity }: { readonly parity: MonthView['parity'] }) {
  if (!parity) return <Badge tone="neutral">Not checked</Badge>;
  if (parity.error) return <Badge tone="danger">Could not check</Badge>;
  if (!parity.matches)
    return (
      <Badge
        tone="danger"
        icon={<XCircle aria-hidden />}
      >{`Differs in ${plural(parity.differences.length, 'account', 'accounts')}`}</Badge>
    );
  if (parity.stale) return <Badge tone="warning">Check again</Badge>;
  return (
    <Badge tone="success" icon={<CheckCircle2 aria-hidden />}>
      Matches to the cent
    </Badge>
  );
}

function Differences({ month, lines }: { readonly month: string; readonly lines: readonly ParityLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div
      className="mt-3 overflow-x-auto rounded-lg border border-border-subtle"
      data-testid={`parity-differences-${month}`}
    >
      <table className="w-full min-w-[560px] text-sm">
        <thead className="bg-muted text-left text-xs text-fg-muted">
          <tr>
            <th className="px-3 py-2 font-medium">QuickBooks account</th>
            <th className="px-3 py-2 font-medium">Ledger accounts</th>
            <th className="px-3 py-2 text-right font-medium">In Ledger</th>
            <th className="px-3 py-2 text-right font-medium">In QuickBooks</th>
            <th className="px-3 py-2 text-right font-medium">Difference</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {lines.map((line) => (
            <tr key={line.remoteId}>
              <td className="px-3 py-2 text-fg">{line.remoteName}</td>
              <td className="px-3 py-2">
                {line.ledgerAccounts.map((account) => (
                  <Link
                    key={account.id}
                    href={`/journal?account=${account.id}&from=${month}-01&to=${monthEnd(month)}`}
                    className="mr-2 text-fg-link hover:underline"
                  >
                    {account.number} {account.name}
                  </Link>
                ))}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCents(line.ledgerCents)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatCents(line.remoteCents)}</td>
              <td className="px-3 py-2 text-right font-semibold text-danger-text tabular-nums">
                {formatCents(line.differenceCents)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ParityMonths({
  months,
  canCheck,
  focusMonth,
}: {
  readonly months: readonly MonthView[];
  readonly canCheck: boolean;
  readonly focusMonth: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Record<string, ParityReport>>({});
  const [, start] = useTransition();
  if (months.length === 0)
    return <p className="text-sm text-fg-secondary">Months show here from the start date on.</p>;
  return (
    <ul className="divide-y divide-border-subtle" data-testid="parity-months">
      {months.map((row) => {
        const latest = fresh[row.month];
        const parity: MonthView['parity'] = latest
          ? {
              checkedAt: latest.checkedAt,
              matches: latest.matches,
              differences: latest.differences,
              error: latest.error,
              stale: false,
            }
          : row.parity;
        return (
          <li
            key={row.month}
            className={`py-3 ${focusMonth === row.month ? 'rounded-lg bg-selected/40 px-2' : ''}`}
            data-testid={`parity-${row.month}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-fg">{monthWords(row.month)}</p>
                <p className="text-xs text-fg-muted">
                  {plural(row.sent, 'record', 'records')} in QuickBooks
                  {row.waiting > 0 ? `, ${row.waiting} waiting` : ''}
                  {row.failed > 0 ? `, ${row.failed} did not go` : ''}
                  {parity
                    ? `. Checked ${new Date(parity.checkedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <ParityStatus parity={parity} />
                {canCheck ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === row.month}
                    disabled={busy !== null}
                    onClick={() => {
                      setBusy(row.month);
                      start(async () => {
                        const result = await checkParityAction({ month: row.month });
                        setBusy(null);
                        if (!result.ok) return void toast.error(result.error.message);
                        setFresh((all) => ({ ...all, [row.month]: result.data }));
                        if (result.data.error) toast.error(result.data.error);
                        else if (result.data.matches)
                          toast.success(`${monthWords(row.month)} matches QuickBooks to the cent`);
                        else
                          toast.error(
                            `${monthWords(row.month)} differs in ${plural(result.data.differences.length, 'account', 'accounts')}`,
                          );
                        router.refresh();
                      });
                    }}
                    data-testid={`parity-check-${row.month}`}
                  >
                    Check totals
                  </Button>
                ) : null}
              </div>
            </div>
            {busy === row.month ? (
              <div className="mt-2">
                <BrandLoader label="Asking QuickBooks for its totals" size={40} />
              </div>
            ) : null}
            {parity?.error ? <p className="mt-2 text-sm text-danger-text">{parity.error}</p> : null}
            {parity && !parity.matches ? <Differences month={row.month} lines={parity.differences} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ settings */

const TAX_OPTIONS = [
  {
    value: 'item_liability',
    label: 'Tax as its own line on a tax item (recommended)',
    description:
      'Each rate goes on an item "Sales tax: rate name" that posts to that rate\'s tax account. QuickBooks totals equal Ledger\'s.',
  },
  {
    value: 'clearing_journal',
    label: 'Tax through a clearing account plus a journal entry',
    description:
      'Use this if QuickBooks refuses a tax account on an item. Each invoice adds one journal entry moving the tax to the tax account.',
  },
];

export function SyncSettingsForm({
  startDate,
  taxMode,
  canManage,
}: {
  readonly startDate: string;
  readonly taxMode: string;
  readonly canManage: boolean;
}) {
  const { pending, run } = useAct();
  const [date, setDate] = useState(startDate);
  const [mode, setMode] = useState(taxMode);
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        run(
          () => saveSyncSettingsAction({ startDate: date, taxMode: mode as 'item_liability' }),
          () => 'Saved',
        );
      }}
      data-testid="sync-settings"
    >
      <Field label="Start date" hint="Nothing dated before it is sent, because it is already in QuickBooks.">
        {({ inputId }) => (
          <IsoDatePicker
            id={inputId}
            value={date}
            onChange={(value) => setDate(value ?? date)}
            disabled={!canManage}
          />
        )}
      </Field>
      <Field
        label="How sales tax goes to QuickBooks"
        hint={TAX_OPTIONS.find((option) => option.value === mode)?.description}
      >
        {({ inputId }) => (
          <Select
            id={inputId}
            value={mode}
            onValueChange={setMode}
            options={TAX_OPTIONS}
            disabled={!canManage}
          />
        )}
      </Field>
      {canManage ? (
        <div className="sm:col-span-2">
          <Button type="submit" variant="secondary" loading={pending} data-testid="sync-settings-save">
            Save start date and tax
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/* ------------------------------------------------------------------ start fresh */

export function StartFresh({
  companyName,
  current,
  isOwner,
}: {
  readonly companyName: string;
  readonly current: string | null;
  readonly isOwner: boolean;
}) {
  const { pending, run } = useAct();
  const [typed, setTyped] = useState('');
  return (
    <div className="flex flex-col gap-3" data-testid="start-fresh">
      <p className="text-sm text-fg">
        You signed in to <strong>{companyName}</strong>, but Ledger has been sending to{' '}
        <strong>{current ?? 'another company'}</strong>. Ledger did not switch, so nothing went to the wrong
        books.
      </p>
      {isOwner ? (
        <>
          <p className="text-sm text-fg-secondary">
            To start over with {companyName}, type its name. Ledger forgets every match to the old company and
            you match accounts again. Nothing changes in either QuickBooks company.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-72">
              <Field label="Company name">
                {({ inputId }) => (
                  <Input
                    id={inputId}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    placeholder={companyName}
                    data-testid="start-fresh-name"
                  />
                )}
              </Field>
            </div>
            <Button
              variant="danger"
              loading={pending}
              disabled={typed.trim() === ''}
              onClick={() =>
                run(
                  () => startFreshAction({ companyName: typed }),
                  () => `Connected to ${companyName}. Match accounts next.`,
                )
              }
              data-testid="start-fresh-confirm"
            >
              Start fresh with this company
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-fg-secondary">Only the owner can switch companies.</p>
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() =>
            run(dropPendingCompanyAction, () => `Staying with ${current ?? 'the current company'}`)
          }
          data-testid="start-fresh-cancel"
        >
          Stay with {current ?? 'the current company'}
        </Button>
      </div>
    </div>
  );
}
