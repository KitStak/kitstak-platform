'use client';
/**
 * The lines of one bank or card account (SPEC 6 `/bank/[accountId]`): each line with the match
 * Ledger suggests beside it. A person confirms each one (or ticks the close ones and confirms them
 * together after reading the list); Ledger never confirms on its own. Pick another, Create from this
 * line, Not ours and Undo live on each line.
 */
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CircleSlash,
  ListChecks,
  Plus,
  Search,
  Undo2,
  Wand2,
} from 'lucide-react';
import { Badge, Button, Checkbox, ConfirmDialog, toast } from '@/components/ui';
import { confirmManyAction, confirmMatchAction, undoLineAction } from '@/server/actions/bank';
import type { BankAccountView, BankLineDto, SuggestionDto } from '@/server/domain/bank-reads';
import { formatIsoDate } from '@/lib/dates';
import { choiceInput } from './choice';
import { CreateDialog } from './create-dialog';
import { NotOursDialog } from './not-ours-dialog';
import { PickDialog } from './pick-dialog';
import { directionWords, lineAmount } from './words';

export interface LineAccount {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly kind: 'bank' | 'card';
}

type Dialog = { readonly kind: 'pick' | 'create' | 'not_ours'; readonly line: BankLineDto } | null;

export function LineList({
  account,
  lines,
  options,
  canMatch,
  view,
}: {
  readonly account: LineAccount;
  readonly lines: readonly BankLineDto[];
  readonly options: BankAccountView['options'];
  readonly canMatch: boolean;
  readonly view: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busyLine, setBusyLine] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const strong = useMemo(
    () => lines.filter((line) => line.status === 'unmatched' && line.best?.strong),
    [lines],
  );
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [reviewing, setReviewing] = useState(false);
  const [undoing, setUndoing] = useState<BankLineDto | null>(null);

  const confirm = (line: BankLineDto, suggestion: SuggestionDto) => {
    setBusyLine(line.id);
    start(async () => {
      const result = await confirmMatchAction({ lineId: line.id, choice: choiceInput(suggestion.choice) });
      setBusyLine(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(`Matched: ${suggestion.title}`);
      router.refresh();
    });
  };

  const confirmTicked = () =>
    start(async () => {
      const items = strong
        .filter((line) => ticked.has(line.id))
        .map((line) => ({ lineId: line.id, choice: choiceInput(line.best!.choice) }));
      const result = await confirmManyAction({ items });
      setReviewing(false);
      if (!result.ok) return void toast.error(result.error.message);
      setTicked(new Set());
      if (result.data.failed.length > 0)
        toast.error(
          `${result.data.confirmed} matched. ${result.data.failed.length} could not be: ${result.data.failed[0]!.message}`,
        );
      else
        toast.success(`${result.data.confirmed} ${result.data.confirmed === 1 ? 'line' : 'lines'} matched`);
      router.refresh();
    });

  const undo = (line: BankLineDto) =>
    start(async () => {
      const result = await undoLineAction({ lineId: line.id });
      setUndoing(null);
      if (!result.ok) return void toast.error(result.error.message);
      toast.success(
        line.status === 'matched'
          ? 'Match undone. The line waits for a match again.'
          : 'The line waits for a match again.',
      );
      router.refresh();
    });

  const allTicked = strong.length > 0 && strong.every((line) => ticked.has(line.id));
  const pickedStrong = strong.filter((line) => ticked.has(line.id));

  return (
    <div className="flex flex-col gap-3">
      {canMatch && strong.length > 1 && view === 'to_match' ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-panel px-4 py-3 shadow-xs"
          data-testid="bank-bulk"
        >
          <label className="flex items-center gap-3 text-sm text-fg">
            <Checkbox
              checked={allTicked}
              onCheckedChange={(value) =>
                setTicked(value === true ? new Set(strong.map((line) => line.id)) : new Set())
              }
              aria-label="Tick every close match"
            />
            <span>
              <strong className="tabular-nums">{strong.length}</strong> lines have a close match in Ledger:
              the same amount, a few days apart. Tick them, read them over, then confirm.
            </span>
          </label>
          <Button
            leadingIcon={<ListChecks aria-hidden />}
            disabled={pickedStrong.length === 0}
            onClick={() => setReviewing(true)}
            data-testid="bank-bulk-confirm"
          >
            Confirm {pickedStrong.length || ''} ticked
          </Button>
        </div>
      ) : null}
      <ul className="flex flex-col gap-2" data-testid="bank-lines">
        {lines.map((line) => (
          <LineRow
            key={line.id}
            line={line}
            canMatch={canMatch}
            busy={pending && busyLine === line.id}
            tickable={canMatch && strong.length > 1 && view === 'to_match' && Boolean(line.best?.strong)}
            ticked={ticked.has(line.id)}
            onTick={(on) =>
              setTicked((current) => {
                const next = new Set(current);
                if (on) next.add(line.id);
                else next.delete(line.id);
                return next;
              })
            }
            onConfirm={(suggestion) => confirm(line, suggestion)}
            onOpen={(kind) => setDialog({ kind, line })}
            onUndo={() => setUndoing(line)}
          />
        ))}
      </ul>
      <ConfirmDialog
        open={reviewing}
        onOpenChange={setReviewing}
        title={`Match ${pickedStrong.length} ${pickedStrong.length === 1 ? 'line' : 'lines'}?`}
        description={
          <span className="block max-h-72 overflow-y-auto">
            {pickedStrong.map((line) => (
              <span
                key={line.id}
                className="block border-b border-border-subtle py-1.5 text-sm last:border-0"
              >
                {formatIsoDate(line.postedOn)}, {directionWords(line.amountCents).toLowerCase()}{' '}
                {lineAmount(line.amountCents)}: <strong>{line.best!.title}</strong>
              </span>
            ))}
          </span>
        }
        confirmLabel={`Confirm ${pickedStrong.length}`}
        loading={pending}
        onConfirm={confirmTicked}
      />
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => !open && setUndoing(null)}
        title={undoing?.status === 'matched' ? 'Undo this match?' : 'Undo not ours?'}
        description={
          undoing?.status === 'matched'
            ? 'The line waits for a match again. What it was matched to stays in Ledger and can be matched again.'
            : 'The line waits for a match again.'
        }
        confirmLabel="Undo"
        loading={pending}
        onConfirm={() => undoing && undo(undoing)}
      />
      {dialog?.kind === 'pick' ? <PickDialog line={dialog.line} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'create' ? (
        <CreateDialog
          line={dialog.line}
          account={account}
          options={options}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'not_ours' ? (
        <NotOursDialog line={dialog.line} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}

function LineRow({
  line,
  canMatch,
  busy,
  tickable,
  ticked,
  onTick,
  onConfirm,
  onOpen,
  onUndo,
}: {
  readonly line: BankLineDto;
  readonly canMatch: boolean;
  readonly busy: boolean;
  readonly tickable: boolean;
  readonly ticked: boolean;
  readonly onTick: (on: boolean) => void;
  readonly onConfirm: (suggestion: SuggestionDto) => void;
  readonly onOpen: (kind: 'pick' | 'create' | 'not_ours') => void;
  readonly onUndo: () => void;
}) {
  const moneyIn = BigInt(line.amountCents) > BigInt(0);
  const Arrow = moneyIn ? ArrowDownLeft : ArrowUpRight;
  return (
    <li
      className="grid gap-3 rounded-xl border border-border-subtle bg-panel p-3 shadow-xs md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:p-4"
      data-testid="bank-line"
      data-status={line.status}
    >
      <div className="flex min-w-0 items-start gap-3">
        {tickable ? (
          <Checkbox
            checked={ticked}
            onCheckedChange={(value) => onTick(value === true)}
            aria-label={`Tick the line of ${formatIsoDate(line.postedOn)}, ${lineAmount(line.amountCents)}`}
            className="mt-1"
          />
        ) : null}
        <span
          className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-full ${moneyIn ? 'bg-success-subtle text-success-text' : 'bg-muted text-fg-secondary'}`}
        >
          <Arrow aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-fg" title={line.description}>
            {line.description}
          </p>
          <p className="text-xs text-fg-muted">
            {formatIsoDate(line.postedOn)}
            {line.checkNumber ? `, check ${line.checkNumber}` : ''}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p
            className={`text-base font-semibold tabular-nums ${moneyIn ? 'text-success-text' : 'text-fg'}`}
            data-testid="bank-line-amount"
          >
            {moneyIn ? '+' : '-'}
            {lineAmount(line.amountCents)}
          </p>
          <p className="text-xs text-fg-muted">{directionWords(line.amountCents)}</p>
        </div>
      </div>
      <div className="min-w-0 border-t border-border-subtle pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
        {line.status === 'matched' ? (
          <Matched line={line} canMatch={canMatch} onUndo={onUndo} />
        ) : line.status === 'not_ours' ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 text-sm">
              <Badge tone="neutral" icon={<CircleSlash aria-hidden className="size-3" />}>
                Not ours
              </Badge>
              <p className="mt-1 text-fg-secondary">{line.note}</p>
              {line.decidedBy ? <p className="text-xs text-fg-muted">Marked by {line.decidedBy}</p> : null}
            </div>
            {canMatch && !line.reconciledTo ? (
              <Button variant="ghost" size="sm" leadingIcon={<Undo2 aria-hidden />} onClick={onUndo}>
                Undo
              </Button>
            ) : null}
          </div>
        ) : (
          <Unmatched line={line} canMatch={canMatch} busy={busy} onConfirm={onConfirm} onOpen={onOpen} />
        )}
      </div>
    </li>
  );
}

function Matched({
  line,
  canMatch,
  onUndo,
}: {
  readonly line: BankLineDto;
  readonly canMatch: boolean;
  readonly onUndo: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 text-sm">
        <Badge tone="success" icon={<Check aria-hidden className="size-3" />}>
          Matched
        </Badge>
        <ul className="mt-1">
          {line.matches.map((match, index) => (
            <li key={`${match.type}-${index}`} className="truncate text-fg">
              {match.href ? (
                <Link href={match.href} className="hover:underline">
                  {match.label}
                </Link>
              ) : (
                match.label
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">
          {line.decidedBy ? `Confirmed by ${line.decidedBy}` : 'Confirmed'}
          {line.decidedAt ? ` on ${formatIsoDate(line.decidedAt.slice(0, 10))}` : ''}
          {line.reconciledTo ? `. Reconciled to ${formatIsoDate(line.reconciledTo)}` : ''}
        </p>
      </div>
      {canMatch && !line.reconciledTo ? (
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Undo2 aria-hidden />}
          onClick={onUndo}
          data-testid="bank-line-undo"
        >
          Undo
        </Button>
      ) : null}
    </div>
  );
}

function Unmatched({
  line,
  canMatch,
  busy,
  onConfirm,
  onOpen,
}: {
  readonly line: BankLineDto;
  readonly canMatch: boolean;
  readonly busy: boolean;
  readonly onConfirm: (suggestion: SuggestionDto) => void;
  readonly onOpen: (kind: 'pick' | 'create' | 'not_ours') => void;
}) {
  const best = line.best;
  return (
    <div className="flex flex-col gap-2">
      {best ? (
        <div
          className="rounded-lg border border-border-subtle bg-muted px-3 py-2"
          data-testid="bank-suggestion"
        >
          <p className="text-xs font-medium text-fg-muted">
            {best.kind === 'transfer_pair'
              ? 'Looks like a transfer'
              : best.kind === 'payments'
                ? 'Looks like a deposit of'
                : 'Looks like'}
          </p>
          <p className="font-medium text-fg">{best.title}</p>
          {best.parts.length > 1 || best.kind !== 'record' ? (
            <ul className="mt-0.5 text-xs text-fg-secondary">
              {best.parts.map((part) => (
                <li key={part} className="truncate">
                  {part}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-fg-secondary">{best.parts[0]}</p>
          )}
          <p className="mt-1 flex flex-wrap gap-1">
            {best.reasons.map((reason) => (
              <span
                key={reason}
                className="rounded-full bg-panel px-2 py-0.5 text-2xs text-fg-secondary ring-1 ring-border-subtle"
              >
                {reason}
              </span>
            ))}
          </p>
        </div>
      ) : line.rule ? (
        <div
          className="rounded-lg border border-border-subtle bg-muted px-3 py-2 text-sm"
          data-testid="bank-rule-hint"
        >
          <p className="flex items-center gap-1 text-xs font-medium text-fg-muted">
            <Wand2 aria-hidden className="size-3.5" />
            Your rule for &ldquo;{line.rule.contains}&rdquo;
          </p>
          <p className="text-fg">{line.rule.accountLabel ?? line.rule.vendorName}</p>
          <p className="text-xs text-fg-secondary">
            Nothing in Ledger is behind this line yet. Create it from the line in one step.
          </p>
        </div>
      ) : (
        <p className="text-sm text-fg-secondary" data-testid="bank-no-suggestion">
          Nothing in Ledger has this amount near this date. Record what it was from the line, or pick a record
          yourself.
        </p>
      )}
      {canMatch ? (
        <div className="flex flex-wrap gap-2">
          {best ? (
            <Button
              size="sm"
              leadingIcon={<Check aria-hidden />}
              loading={busy}
              onClick={() => onConfirm(best)}
              data-testid="bank-confirm"
            >
              Confirm
            </Button>
          ) : (
            <Button
              size="sm"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => onOpen('create')}
              data-testid="bank-create"
            >
              Create from this line
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Search aria-hidden />}
            onClick={() => onOpen('pick')}
            data-testid="bank-pick"
          >
            Pick another{line.otherCount > 0 ? ` (${line.otherCount})` : ''}
          </Button>
          {best ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Plus aria-hidden />}
              onClick={() => onOpen('create')}
            >
              Create from this line
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<CircleSlash aria-hidden />}
            onClick={() => onOpen('not_ours')}
            data-testid="bank-not-ours"
          >
            Not ours
          </Button>
        </div>
      ) : null}
    </div>
  );
}
