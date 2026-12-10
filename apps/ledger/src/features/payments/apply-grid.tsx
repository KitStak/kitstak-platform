'use client';
/** The apply grid (SPEC 4.6.5): each open invoice with its balance, what is in dispute, and the amount to apply. */
import { Input, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '@/components/ui';
import { formatIsoDate } from '@/lib/dates';
import { centsToInput, formatCents } from '@/lib/money';
import type { OpenInvoiceOption } from '@/server/domain/payment-reads';

export interface ApplyRow {
  readonly invoice: OpenInvoiceOption;
  readonly amount: string;
}

export function ApplyGrid({
  rows,
  errors,
  onChange,
  today,
}: {
  readonly rows: readonly ApplyRow[];
  readonly errors: Readonly<Record<string, string>>;
  readonly onChange: (index: number, value: string) => void;
  readonly today?: string;
}) {
  return (
    <Table aria-label="Open invoices" data-testid="apply-grid">
      <TableHead>
        <tr>
          <TableHeaderCell>Invoice</TableHeaderCell>
          <TableHeaderCell className="hidden sm:table-cell">Due</TableHeaderCell>
          <TableHeaderCell numeric>Open</TableHeaderCell>
          <TableHeaderCell numeric className="hidden sm:table-cell">
            In dispute
          </TableHeaderCell>
          <TableHeaderCell numeric>Apply</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {rows.map((row, index) => {
          const error = errors[`applications.${index}.amount`];
          const late = today && row.invoice.dueDate && row.invoice.dueDate < today;
          return (
            <TableRow key={row.invoice.id} data-testid="apply-row">
              <TableCell>
                <span className="font-medium whitespace-nowrap tabular-nums">{row.invoice.number}</span>
                <span className="block text-xs text-fg-muted">
                  Sent {formatIsoDate(row.invoice.issueDate)}
                </span>
                {/* On a phone the Due and In dispute columns fold in here, so the row fits without scrolling sideways. */}
                <span className={`block text-xs sm:hidden ${late ? 'text-warning-text' : 'text-fg-muted'}`}>
                  Due {formatIsoDate(row.invoice.dueDate ?? row.invoice.issueDate)}
                </span>
                {BigInt(row.invoice.disputedCents) > BigInt(0) ? (
                  <span className="block text-xs text-warning-text sm:hidden">
                    {formatCents(row.invoice.disputedCents)} in dispute
                  </span>
                ) : null}
              </TableCell>
              <TableCell className={`hidden tabular-nums sm:table-cell ${late ? 'text-warning-text' : ''}`}>
                {formatIsoDate(row.invoice.dueDate ?? row.invoice.issueDate)}
              </TableCell>
              <TableCell numeric>{formatCents(row.invoice.balanceCents)}</TableCell>
              <TableCell numeric className="hidden sm:table-cell">
                {BigInt(row.invoice.disputedCents) > BigInt(0) ? (
                  formatCents(row.invoice.disputedCents)
                ) : (
                  <span className="text-fg-muted">None</span>
                )}
              </TableCell>
              <TableCell numeric>
                <div className="ml-auto flex flex-col items-end gap-1 sm:w-40">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-2xs font-medium text-fg-secondary hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                      onClick={() => onChange(index, centsToInput(row.invoice.balanceCents))}
                      aria-label={`Pay all of ${row.invoice.number}`}
                    >
                      All
                    </button>
                    <Input
                      aria-label={`Amount for ${row.invoice.number}`}
                      invalid={Boolean(error)}
                      inputMode="decimal"
                      value={row.amount}
                      placeholder="0.00"
                      onChange={(event) => onChange(index, event.target.value)}
                      className="w-24 text-right tabular-nums sm:w-28"
                      data-testid="apply-amount"
                    />
                  </div>
                  {error ? (
                    <span className="text-2xs font-medium text-danger-text" role="alert">
                      {error}
                    </span>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
