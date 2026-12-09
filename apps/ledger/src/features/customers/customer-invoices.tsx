import Link from 'next/link';
import { ButtonLink } from '@/components/ledger/button-link';
import {
  EmptyState,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { InvoiceStatusBadge } from '@/features/invoices/status';
import type { InvoiceListRow } from '@/server/domain/invoice-reads';
import { formatIsoDate } from '@/lib/dates';
import { formatCents } from '@/lib/money';
import { routes } from '@/lib/routes';

/** The customer's invoices and credit notes, newest first (SPEC 6 `/customers/[id]`). */
export function CustomerInvoices({
  rows,
  canWrite,
  customerId,
}: {
  readonly rows: readonly InvoiceListRow[];
  readonly canWrite: boolean;
  readonly customerId: string;
}) {
  const newHref = `${routes.newInvoice()}?customer=${customerId}`;
  if (rows.length === 0) {
    return (
      <EmptyState
        title="No invoices yet"
        description="Invoices and credit notes for this customer show here."
        illustration="board"
        actions={canWrite ? <ButtonLink href={newHref}>New invoice</ButtonLink> : undefined}
      />
    );
  }
  return (
    <Table aria-label="Invoices" data-testid="customer-invoices">
      <TableHead>
        <tr>
          <TableHeaderCell>Number</TableHeaderCell>
          <TableHeaderCell>Date</TableHeaderCell>
          <TableHeaderCell>Due</TableHeaderCell>
          <TableHeaderCell numeric>Total</TableHeaderCell>
          <TableHeaderCell numeric>Balance</TableHeaderCell>
          <TableHeaderCell>Status</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell>
              <Link
                href={routes.invoice(row.number ?? row.id)}
                className="font-medium text-fg hover:underline"
              >
                {row.number ?? (row.kind === 'invoice' ? 'Draft invoice' : 'Draft credit note')}
              </Link>
            </TableCell>
            <TableCell>{formatIsoDate(row.issueDate)}</TableCell>
            <TableCell>{row.kind === 'invoice' ? formatIsoDate(row.dueDate) : ''}</TableCell>
            <TableCell numeric>{formatCents(row.totalCents)}</TableCell>
            <TableCell numeric>{row.status === 'draft' ? '' : formatCents(row.balanceCents)}</TableCell>
            <TableCell>
              <InvoiceStatusBadge status={row.status} overdue={row.overdue} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
