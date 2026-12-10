'use client';
/**
 * Import balances from a file (payroll, docs/crew/SPEC.md 4.8 and 7). Columns: employee_number,
 * time_off_code (code or name, like PTO), balance_hours and as_of, plus optional mode (set or add)
 * and note (`src/lib/csv/balances.ts`). Crew checks every row
 * and shows what changes before anything is saved; rows with a problem are skipped. A saved file can be
 * undone for 7 days.
 */
import { useState } from 'react';
import { Download, FileUp, RotateCcw, Upload } from 'lucide-react';
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@/components/ui';
import {
  checkBalanceImportAction,
  commitBalanceImportAction,
  undoBalanceImportAction,
} from '@/server/actions/attendance';
import type { ImportCheck, ImportRowInput } from '@/server/domain/time-off-balances';
import type { BalanceImportDto } from '@/server/domain/time-off-balances';
import { useRun } from '@/features/people/bits';
import { formatDate, formatWhen } from '@/lib/dates';
import { BALANCE_TEMPLATE, readBalanceFile } from '@/lib/csv';
import { balanceText } from '@/lib/time-off';

export function BalanceImport({ imports }: { readonly imports: readonly BalanceImportDto[] }) {
  const { run, pending } = useRun();
  const [file, setFile] = useState<{ name: string; rows: ImportRowInput[] } | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);

  const read = async (picked: File | undefined) => {
    if (!picked) return;
    const text = await picked.text();
    const { rows, missing } = readBalanceFile(text);
    if (missing.length > 0) {
      toast.error(
        'Some columns are missing',
        `The file needs these columns: ${missing.join(', ')}. Download the template to see the layout.`,
      );
      return;
    }
    if (rows.length === 0) {
      toast.error('The file has no rows', 'Add one row per person and kind of time off.');
      return;
    }
    setFile({ name: picked.name, rows });
    const result = await run('check', () => checkBalanceImportAction({ rows }), {
      refresh: false,
      failure: 'Could not check the file',
    });
    setCheck(result);
  };

  const commit = async () => {
    if (!file) return;
    const done = await run(
      'commit',
      () => commitBalanceImportAction({ rows: file.rows, fileName: file.name }),
      { success: 'Balances saved' },
    );
    if (done) {
      setFile(null);
      setCheck(null);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-testid="balance-import">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-within:outline-2 focus-within:outline-focus">
          <Upload aria-hidden className="size-4" />
          Import balances
          <input
            type="file"
            accept=".csv,text/csv,.txt,text/plain"
            className="sr-only"
            onChange={(event) => void read(event.target.files?.[0])}
            data-testid="balance-file"
          />
        </label>
        <a
          href={`data:text/csv;charset=utf-8,${encodeURIComponent(BALANCE_TEMPLATE)}`}
          download="crew-time-off-balances-template.csv"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-fg-link hover:underline"
        >
          <Download aria-hidden className="size-4" />
          Template
        </a>
        <span className="text-xs text-fg-secondary">
          One row per person and kind: employee number, time off code (PTO, SICK), balance hours and the as of
          date. Mode set or add is optional.
        </span>
      </div>
      {check && file ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3"
          data-testid="balance-check"
        >
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <FileUp aria-hidden className="size-4 text-icon" />
            <span className="font-medium text-fg">{file.name}</span>
            <Badge tone="success">{check.ok} change</Badge>
            {check.unchanged > 0 ? <Badge>{check.unchanged} already right</Badge> : null}
            {check.errors > 0 ? <Badge tone="danger">{check.errors} with a problem</Badge> : null}
          </p>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Row</TableHeaderCell>
                <TableHeaderCell>Person</TableHeaderCell>
                <TableHeaderCell>Kind</TableHeaderCell>
                <TableHeaderCell>As of</TableHeaderCell>
                <TableHeaderCell numeric>Balance on that date</TableHeaderCell>
                <TableHeaderCell numeric>Balance now</TableHeaderCell>
                <TableHeaderCell>Problem</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {check.rows.slice(0, 200).map((row) => (
                <TableRow key={row.line}>
                  <TableCell className="tabular-nums">{row.line}</TableCell>
                  <TableCell>{row.name ?? row.number}</TableCell>
                  <TableCell>{row.typeName ?? ''}</TableCell>
                  <TableCell className="tabular-nums">{row.onDate ? formatDate(row.onDate) : ''}</TableCell>
                  <TableCell numeric data-testid="balance-on-date">
                    <BeforeAfter before={row.asOfBefore} after={row.asOfAfter} changed={row.delta !== 0} />
                  </TableCell>
                  <TableCell numeric data-testid="balance-now">
                    <BeforeAfter before={row.nowBefore} after={row.nowAfter} changed={row.delta !== 0} />
                  </TableCell>
                  <TableCell className="text-danger-text">{row.error ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="text-xs text-fg-secondary">
            A balance is what was left on its as of date. Time off used after that date still counts, so the
            balance now can be lower than the file says.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              loading={pending === 'commit'}
              disabled={check.ok === 0}
              onClick={() => void commit()}
              data-testid="balance-commit"
            >
              {check.errors > 0
                ? `Save ${check.ok} and skip ${check.errors}`
                : `Save ${check.ok} ${check.ok === 1 ? 'balance' : 'balances'}`}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setFile(null);
                setCheck(null);
              }}
            >
              Throw it away
            </Button>
          </div>
        </div>
      ) : null}
      {imports.length > 0 ? (
        <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle text-sm">
          {imports.map((entry) => (
            <li key={entry.importRef} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="text-fg">{entry.note ?? 'Balance file'}</span>
              <span className="text-xs text-fg-secondary">
                {entry.rows} rows, {formatWhen(entry.at)}
              </span>
              {entry.canUndo ? (
                <Button
                  size="xs"
                  variant="ghost"
                  className="ml-auto"
                  leadingIcon={<RotateCcw aria-hidden />}
                  loading={pending === `undo-${entry.importRef}`}
                  onClick={() =>
                    void run(
                      `undo-${entry.importRef}`,
                      () => undoBalanceImportAction({ importRef: entry.importRef }),
                      { success: 'Import undone' },
                    )
                  }
                >
                  Undo
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "40.00 h to 32.00 h" when a row changes a balance, just the balance when it does not. */
function BeforeAfter({
  before,
  after,
  changed,
}: {
  readonly before: number | null;
  readonly after: number | null;
  readonly changed: boolean;
}) {
  if (before === null || after === null) return null;
  if (!changed) return <span className="text-fg-muted">{balanceText(after)}</span>;
  return (
    <span className="whitespace-nowrap">
      <span className="text-fg-secondary">{balanceText(before)}</span>
      <span className="text-fg-muted"> to </span>
      <span className="font-medium text-fg">{balanceText(after)}</span>
    </span>
  );
}
