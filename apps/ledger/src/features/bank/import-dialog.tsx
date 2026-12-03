'use client';
/**
 * Import a statement (SPEC 4.9, 6 `/bank`): pick the account and the file (CSV, OFX or QFX), Ledger
 * reads it and says what is new and what it already has, then the person brings the new lines in.
 * A CSV whose columns Ledger cannot place gets a column picker. The same file twice adds nothing.
 */
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileUp, Upload } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Field,
  GridSelect,
  Spinner,
  toast,
} from '@/components/ui';
import type { StatementCheck, StatementResult } from '@/server/domain/bank-import';
import { STATEMENT_COLUMNS } from '@/lib/bank-statement';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';
import { directionWords, signedLineAmount } from './words';

const COLUMN_OPTIONS = [
  { value: '', label: 'Leave out' },
  ...STATEMENT_COLUMNS.map((column) => ({ value: column.key, label: column.label ?? column.key })),
];

async function send<T>(form: FormData): Promise<T> {
  const response = await fetch('/api/v1/bank/statements', {
    method: 'POST',
    body: form,
    credentials: 'same-origin',
  });
  const body = (await response.json().catch(() => null)) as { data?: T; error?: { message: string } } | null;
  if (!response.ok || !body?.data)
    throw new Error(body?.error?.message ?? 'Ledger could not read that file. Try again.');
  return body.data;
}

export function ImportStatementButton({
  accounts,
  defaultAccountId,
  autoOpen,
  variant = 'primary',
}: {
  readonly accounts: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: 'bank' | 'card';
  }[];
  readonly defaultAccountId: string;
  readonly autoOpen?: boolean;
  readonly variant?: 'primary' | 'secondary';
}) {
  const router = useRouter();
  const [open, setOpen] = useState(Boolean(autoOpen));
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState<StatementCheck | null>(null);
  const [columns, setColumns] = useState<{ header: string; column: string | null }[] | null>(null);
  const [busy, setBusy] = useState<'check' | 'import' | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setFile(null);
      setChecked(null);
      setColumns(null);
    }
  };

  const form = (mode: 'check' | 'import', picked: File, cols: typeof columns) => {
    const data = new FormData();
    data.append('file', picked);
    data.append('bankAccountId', accountId);
    data.append('mode', mode);
    if (cols) data.append('columns', JSON.stringify(cols));
    return data;
  };

  const check = async (picked: File, cols: typeof columns = null) => {
    setFile(picked);
    setBusy('check');
    try {
      const result = await send<StatementCheck>(form('check', picked, cols));
      setChecked(result);
      if (result.columns.length > 0 && (result.fatal || cols))
        setColumns(result.columns.map((column) => ({ ...column })));
    } catch (error) {
      setChecked(null);
      toast.error(error instanceof Error ? error.message : 'Ledger could not read that file.');
    } finally {
      setBusy(null);
    }
  };

  const bringIn = async () => {
    if (!file) return;
    setBusy('import');
    try {
      const result = await send<StatementResult>(form('import', file, columns));
      toast.success(
        result.newCount === 0
          ? 'Nothing new: every line was already in Ledger'
          : `${result.newCount} ${result.newCount === 1 ? 'line' : 'lines'} brought in${result.duplicateCount > 0 ? `, ${result.duplicateCount} already in Ledger` : ''}`,
      );
      changeOpen(false);
      router.push(routes.bankAccount(accountId, 'to_match'));
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The statement did not come in. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const pick = (files: FileList | null) => {
    const first = files?.[0];
    if (first) void check(first);
  };

  return (
    <>
      <Button
        variant={variant}
        leadingIcon={<Upload aria-hidden />}
        onClick={() => {
          setAccountId(accounts.some((account) => account.id === accountId) ? accountId : defaultAccountId);
          setOpen(true);
        }}
        data-testid="bank-import"
      >
        Import a statement
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent size="lg">
          <DialogHeader
            title="Import a statement"
            description="Download it from your bank's website as CSV, OFX or QFX. Ledger only reads it; nothing is posted until you match a line."
          />
          <DialogBody className="flex flex-col gap-4">
            <Field label="Account">
              {({ inputId }) => (
                <GridSelect
                  id={inputId}
                  value={accountId}
                  onValueChange={(value) => {
                    setAccountId(value);
                    setChecked(null);
                    setFile(null);
                  }}
                  options={accounts.map((account) => ({ value: account.id, label: account.label }))}
                  aria-label="Account"
                />
              )}
            </Field>
            <label
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm transition-colors ${dragging ? 'border-primary bg-selected/40' : 'border-border-input hover:border-border-input-hover'}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                pick(event.dataTransfer.files);
              }}
              data-testid="bank-import-drop"
            >
              {busy === 'check' ? <Spinner /> : <FileUp aria-hidden className="size-6 text-fg-muted" />}
              <span className="font-medium text-fg">
                {file ? file.name : 'Drop the statement here, or pick it'}
              </span>
              <span className="text-xs text-fg-muted">CSV, OFX or QFX, up to 5 MB</span>
              <input
                ref={input}
                type="file"
                accept=".csv,.ofx,.qfx,.txt,text/csv,application/x-ofx"
                className="sr-only"
                onChange={(event) => {
                  pick(event.target.files);
                  event.target.value = '';
                }}
                data-testid="bank-import-file"
              />
            </label>
            {checked ? <CheckSummary checked={checked} /> : null}
            {columns && file ? (
              <section className="rounded-lg border border-border-subtle p-3" aria-label="Columns">
                <h3 className="text-sm font-semibold text-fg">Which column is which?</h3>
                <p className="mb-3 text-xs text-fg-muted">
                  Ledger needs a date, a description, and either one amount or money in and money out.
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {columns.map((column, index) => (
                    <Field key={`${column.header}-${index}`} label={column.header || `Column ${index + 1}`}>
                      {({ inputId }) => (
                        <GridSelect
                          id={inputId}
                          value={column.column ?? ''}
                          onValueChange={(value) =>
                            setColumns((current) =>
                              current
                                ? current.map((row, i) =>
                                    i === index ? { ...row, column: value || null } : row,
                                  )
                                : current,
                            )
                          }
                          options={COLUMN_OPTIONS}
                          aria-label={`Column ${column.header}`}
                        />
                      )}
                    </Field>
                  ))}
                </div>
                <Button
                  variant="secondary"
                  className="mt-3"
                  onClick={() => void check(file, columns)}
                  loading={busy === 'check'}
                >
                  Read it again with these columns
                </Button>
              </section>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            {checked && !checked.fatal && checked.newCount === 0 ? (
              <Button variant="secondary" onClick={() => void bringIn()} loading={busy === 'import'}>
                Nothing new, open the account
              </Button>
            ) : (
              <Button
                onClick={() => void bringIn()}
                loading={busy === 'import'}
                disabled={!checked || Boolean(checked.fatal) || busy !== null}
                data-testid="bank-import-confirm"
              >
                {checked && !checked.fatal
                  ? `Bring in ${checked.newCount} ${checked.newCount === 1 ? 'line' : 'lines'}`
                  : 'Bring in'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CheckSummary({ checked }: { readonly checked: StatementCheck }) {
  if (checked.fatal) {
    return (
      <p
        role="alert"
        className="rounded-lg border border-danger/40 bg-danger-subtle px-3 py-2 text-sm text-danger-text"
      >
        {checked.fatal}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="bank-import-check" aria-live="polite">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Fact label="New lines" value={String(checked.newCount)} strong />
        <Fact label="Already in Ledger" value={String(checked.duplicateCount)} />
        <Fact label="Money in" value={formatCents(checked.moneyInCents)} />
        <Fact label="Money out" value={formatCents(checked.moneyOutCents)} />
      </div>
      <p className="text-sm text-fg-secondary">
        {checked.lineCount} {checked.lineCount === 1 ? 'line' : 'lines'} in this{' '}
        {checked.format.toUpperCase()} file
        {checked.startDate && checked.endDate
          ? `, ${formatIsoDate(checked.startDate)} to ${formatIsoDate(checked.endDate)}`
          : ''}
        .
        {checked.endBalanceCents !== null
          ? ` Ending balance ${formatCents(checked.endBalanceCents)}.`
          : ' The file has no ending balance; type it when you reconcile.'}
      </p>
      {checked.warnings.map((warning) => (
        <p
          key={warning}
          className="rounded-lg border border-warning/40 bg-warning-subtle px-3 py-2 text-sm text-warning-text"
        >
          {warning}
        </p>
      ))}
      {checked.problems.length > 0 ? (
        <details className="rounded-lg border border-border-subtle px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium text-fg">
            {checked.problems.length} {checked.problems.length === 1 ? 'row is' : 'rows are'} left out
          </summary>
          <ul className="mt-2 list-disc pl-5 text-fg-secondary">
            {checked.problems.slice(0, 10).map((problem, index) => (
              <li key={`${problem.row}-${index}`}>{problem.message}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm">
        {checked.sample.map((line, index) => (
          <li key={`${line.postedOn}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="min-w-0">
              <span className="block truncate text-fg">{line.description}</span>
              <span className="text-xs text-fg-muted">
                {formatIsoDate(line.postedOn)}
                {line.isNew ? '' : ', already in Ledger'}
              </span>
            </span>
            <span className="shrink-0 text-right tabular-nums">
              <span className="block font-medium text-fg">{signedLineAmount(line.amountCents)}</span>
              <span className="text-xs text-fg-muted">{directionWords(line.amountCents)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Fact({
  label,
  value,
  strong,
}: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
}) {
  return (
    <div className="rounded-lg border border-border-subtle bg-muted px-3 py-2">
      <span className="block text-xs text-fg-muted">{label}</span>
      <span
        className={`block tabular-nums ${strong ? 'text-lg font-semibold text-fg' : 'text-base font-medium text-fg'}`}
      >
        {value}
      </span>
    </div>
  );
}
