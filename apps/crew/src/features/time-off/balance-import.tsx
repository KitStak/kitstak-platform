'use client';
/**
 * Import balances from a file (payroll, docs/crew/SPEC.md 4.8 and 7). Columns: employee_number,
 * type (code or name, like PTO), hours, and optional mode (set or add) and note. Crew checks every row
 * and shows what changes before anything is saved; rows with a problem are skipped. A saved file can be
 * undone for 7 days.
 */
import { useState } from 'react';
import { Download, FileUp, RotateCcw, Upload } from 'lucide-react';
import { Badge, Button, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, toast } from '@/components/ui';
import { checkBalanceImportAction, commitBalanceImportAction, undoBalanceImportAction } from '@/server/actions/attendance';
import type { ImportCheck, ImportRowInput } from '@/server/domain/time-off-balances';
import type { BalanceImportDto } from '@/server/domain/time-off-balances';
import { useRun } from '@/features/people/bits';
import { formatWhen } from '@/lib/dates';
import { parseCsv, toCsv } from '@/lib/csv';
import { balanceText } from '@/lib/time-off';

const HEADER_ALIASES: Readonly<Record<keyof ImportRowInput, readonly string[]>> = {
  number: ['employee_number', 'number', 'employee', 'emp', 'id'],
  type: ['type', 'type_code', 'kind', 'code'],
  hours: ['hours', 'balance', 'balance_hours'],
  mode: ['mode', 'action'],
  note: ['note', 'notes', 'comment'],
};

function toRows(text: string): { rows: ImportRowInput[]; missing: string[] } {
  const parsed = parseCsv(text, { maxRows: 2000 });
  const lower = parsed.headers.map((header) => header.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = (key: keyof ImportRowInput) => lower.findIndex((header) => HEADER_ALIASES[key].includes(header));
  const at = { number: col('number'), type: col('type'), hours: col('hours'), mode: col('mode'), note: col('note') };
  const missing = (['number', 'type', 'hours'] as const).filter((key) => at[key] < 0);
  const rows = parsed.rows
    .filter((row) => row.some((cell) => cell.trim() !== ''))
    .map((row) => ({ number: (row[at.number] ?? '').trim(), type: (row[at.type] ?? '').trim(), hours: (row[at.hours] ?? '').trim(), mode: at.mode >= 0 ? (row[at.mode] ?? '').trim() : null, note: at.note >= 0 ? (row[at.note] ?? '').trim() || null : null }));
  return { rows, missing: missing.map((key) => HEADER_ALIASES[key][0]!) };
}

const TEMPLATE = toCsv(['employee_number', 'type', 'hours', 'mode', 'note'], [
  ['1001', 'PTO', '40', 'set', 'Start of year'],
  ['1001', 'SICK', '24', 'set', ''],
  ['1002', 'PTO', '8', 'add', 'Carried over'],
]);

export function BalanceImport({ imports }: { readonly imports: readonly BalanceImportDto[] }) {
  const { run, pending } = useRun();
  const [file, setFile] = useState<{ name: string; rows: ImportRowInput[] } | null>(null);
  const [check, setCheck] = useState<ImportCheck | null>(null);

  const read = async (picked: File | undefined) => {
    if (!picked) return;
    const text = await picked.text();
    const { rows, missing } = toRows(text);
    if (missing.length > 0) {
      toast.error('Some columns are missing', `The file needs these columns: ${missing.join(', ')}. Download the template to see the layout.`);
      return;
    }
    if (rows.length === 0) {
      toast.error('The file has no rows', 'Add one row per person and kind of time off.');
      return;
    }
    setFile({ name: picked.name, rows });
    const result = await run('check', () => checkBalanceImportAction({ rows }), { refresh: false, failure: 'Could not check the file' });
    setCheck(result);
  };

  const commit = async () => {
    if (!file) return;
    const done = await run('commit', () => commitBalanceImportAction({ rows: file.rows, fileName: file.name }), { success: 'Balances saved' });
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
          <input type="file" accept=".csv,text/csv,.txt,text/plain" className="sr-only" onChange={(event) => void read(event.target.files?.[0])} data-testid="balance-file" />
        </label>
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="crew-time-off-balances-template.csv" className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-fg-link hover:underline">
          <Download aria-hidden className="size-4" />
          Template
        </a>
        <span className="text-xs text-fg-secondary">One row per person and kind: employee number, type (PTO, SICK), hours, and set or add.</span>
      </div>
      {check && file ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3" data-testid="balance-check">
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
                <TableHeaderCell numeric>Now</TableHeaderCell>
                <TableHeaderCell numeric>After</TableHeaderCell>
                <TableHeaderCell>Problem</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {check.rows.slice(0, 200).map((row) => (
                <TableRow key={row.line}>
                  <TableCell className="tabular-nums">{row.line}</TableCell>
                  <TableCell>{row.name ?? row.number}</TableCell>
                  <TableCell>{row.typeName ?? ''}</TableCell>
                  <TableCell numeric>{row.current === null ? '' : balanceText(row.current)}</TableCell>
                  <TableCell numeric className={row.delta !== 0 ? 'font-medium text-fg' : 'text-fg-muted'}>{row.next === null ? '' : balanceText(row.next)}</TableCell>
                  <TableCell className="text-danger-text">{row.error ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex flex-wrap gap-2">
            <Button loading={pending === 'commit'} disabled={check.ok === 0} onClick={() => void commit()} data-testid="balance-commit">
              {check.errors > 0 ? `Save ${check.ok} and skip ${check.errors}` : `Save ${check.ok} ${check.ok === 1 ? 'balance' : 'balances'}`}
            </Button>
            <Button variant="ghost" onClick={() => { setFile(null); setCheck(null); }}>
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
              <span className="text-xs text-fg-secondary">{entry.rows} rows, {formatWhen(entry.at)}</span>
              {entry.canUndo ? (
                <Button size="xs" variant="ghost" className="ml-auto" leadingIcon={<RotateCcw aria-hidden />} loading={pending === `undo-${entry.importRef}`} onClick={() => void run(`undo-${entry.importRef}`, () => undoBalanceImportAction({ importRef: entry.importRef }), { success: 'Import undone' })}>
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
