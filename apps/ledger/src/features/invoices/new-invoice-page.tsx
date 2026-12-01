import 'server-only';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { invoiceDocumentForReader, invoiceEditorLists } from '@/server/domain/invoice-reads';
import { orgToday } from '@/server/domain/invoices';
import { isUuid } from '@/server/domain/_shared';
import { ledgerPage } from '@/server/page';
import { routes } from '@/lib/routes';
import { InvoiceEditor, type EditorInitial } from './invoice-editor';

/**
 * `/invoices/new` (SPEC 4.5.10, 6): `?kind=credit_note` for a credit note, `?customer=<id>` to start
 * with a customer, `?copy=<id or number>` to start from an old invoice. The WMS, Pulse and program
 * sources arrive with their integrations (Phase 9).
 */
export async function NewInvoicePage({ kind: rawKind, customer, copy, from }: { readonly kind?: string; readonly customer?: string; readonly copy?: string; readonly from?: string }) {
  const page = await ledgerPage('/invoices/new', 'invoices');
  if (page.locked) return null;
  if (page.blocked || !page.can('invoice:write')) return <PageBlocked title="New invoice" role={page.access.role} />;
  const kind = rawKind === 'credit_note' ? 'credit_note' : 'invoice';
  if (from && from !== 'manual') {
    return (
      <Page title="New invoice">
        <EmptyState
          title="This source is not connected yet"
          description="Invoices from WMS bills, Pulse and programs arrive once those apps are connected to Ledger. You can type an invoice by hand now."
          illustration="board"
          actions={<ButtonLink href={routes.newInvoice()}>Type an invoice</ButtonLink>}
        />
      </Page>
    );
  }
  const [lists, today] = await Promise.all([invoiceEditorLists(page.ctx), orgToday(page.ctx)]);
  let initial: EditorInitial = {
    id: null,
    version: null,
    customerId: customer && isUuid(customer) && lists.customers.some((row) => row.id === customer) ? customer : null,
    issueDate: today,
    termsId: null,
    dueDate: null,
    poNumber: '',
    memo: '',
    internalNote: '',
    lines: [],
  };
  if (copy) {
    const source = await invoiceDocumentForReader(page.ctx, copy).catch(() => null);
    if (source) {
      initial = {
        ...initial,
        customerId: source.customer.id,
        termsId: source.termsId,
        memo: source.memo ?? '',
        lines: source.lines.map((line) => ({ itemId: line.itemId, description: line.description, quantity: line.quantity, unitPrice: line.unitPrice, accountId: line.accountId, taxRateId: line.taxRateId })),
      };
    }
  }
  if (lists.customers.length === 0) {
    return (
      <Page title={kind === 'invoice' ? 'New invoice' : 'New credit note'}>
        <EmptyState title="Add a customer first" description="An invoice needs a customer with at least one email address for invoices." illustration="workspace" actions={<ButtonLink href={routes.customers()}>Open Customers</ButtonLink>} />
      </Page>
    );
  }
  return (
    <Page
      title={kind === 'invoice' ? 'New invoice' : 'New credit note'}
      subtitle={kind === 'invoice' ? 'It gets its number when you send it. Until then it is a draft and counts for nothing.' : 'A credit note takes money off what a customer owes. It gets its number when you issue it.'}
      actions={
        <ButtonLink href={routes.invoices()} variant="secondary">
          All invoices
        </ButtonLink>
      }
    >
      <InvoiceEditor kind={kind} mode="draft" initial={initial} lists={lists} today={today} />
    </Page>
  );
}
