import 'server-only';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/ledger/button-link';
import { EmptyState } from '@/components/ui';
import { PageBlocked } from '@/features/access/page-blocked';
import { invoiceDocumentForReader, invoiceEditorLists } from '@/server/domain/invoice-reads';
import { orgToday } from '@/server/domain/invoices';
import { isUuid, type DomainContext } from '@/server/domain/_shared';
import { ledgerPage } from '@/server/page';
import { routes } from '@/lib/routes';
import { listWmsBillsToDraft } from '@/server/domain/wms-bills';
import { pulseReadyToBill } from '@/server/domain/pulse-jobs';
import { InvoiceEditor, type EditorInitial } from './invoice-editor';
import { PulseWorkPicker, WmsBillPicker, type PulseCustomerRow } from './source-picker';

/**
 * `/invoices/new` (SPEC 4.5.10, 6): `?kind=credit_note` for a credit note, `?customer=<id>` to start
 * with a customer, `?copy=<id or number>` to start from an old invoice. `?from=wms` lists approved
 * warehouse bills and `?from=pulse` (with `&customer=`) lists Pulse work not billed yet; each drafts
 * an invoice with one click (SPEC 9.3, 9.4). `?from=program` lists the Pulse jobs that bill through
 * a program, which are invoiced from the program.
 */
export async function NewInvoicePage({ kind: rawKind, customer, copy, from }: { readonly kind?: string; readonly customer?: string; readonly copy?: string; readonly from?: string }) {
  const page = await ledgerPage('/invoices/new', 'invoices');
  if (page.locked) return null;
  if (page.blocked || !page.can('invoice:write')) return <PageBlocked title="New invoice" role={page.access.role} />;
  const kind = rawKind === 'credit_note' ? 'credit_note' : 'invoice';
  if (from === 'wms' || from === 'pulse' || from === 'program') return <FromSourcePage ctx={page.ctx} from={from} customer={customer} />;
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


const allInvoices = (
  <ButtonLink href={routes.invoices()} variant="secondary">
    All invoices
  </ButtonLink>
);

async function FromSourcePage({ ctx, from, customer }: { readonly ctx: DomainContext; readonly from: 'wms' | 'pulse' | 'program'; readonly customer?: string }) {
  if (from === 'wms') {
    const bills = await listWmsBillsToDraft(ctx);
    return (
      <Page title="Invoice from WMS" subtitle="Approved warehouse bills that are on no invoice yet. A draft gets the bill's exact lines and amounts." actions={allInvoices}>
        {bills === null ? (
          <EmptyState title="KitStak WMS is not connected" description="Warehouse bills show here once this workspace has KitStak WMS. You can type an invoice by hand now." illustration="board" actions={<ButtonLink href={routes.newInvoice()}>Type an invoice</ButtonLink>} />
        ) : bills.length === 0 ? (
          <EmptyState title="Every approved bill is on an invoice" description="Approve a bill in WMS and press Send to Ledger, or pick it here once it is approved." illustration="board" actions={<ButtonLink href={routes.invoices()}>Open Invoices</ButtonLink>} />
        ) : (
          <WmsBillPicker bills={bills} />
        )}
      </Page>
    );
  }
  const ready = await pulseReadyToBill(ctx, from === 'pulse' && customer && isUuid(customer) ? customer : null);
  const rows = (ready ?? []).filter((row) => row.coreCustomerId !== null && (from === 'program' ? row.billsThroughProgram !== null : true));
  const byCustomer = new Map<string, PulseCustomerRow>();
  for (const row of rows) {
    const id = row.coreCustomerId!;
    const was = byCustomer.get(id) ?? { customerId: id, customerName: row.clientName ?? 'Customer', jobs: [] };
    byCustomer.set(id, { ...was, jobs: [...was.jobs, { jobId: row.jobId, label: `Job ${row.jobNumber}: ${row.jobName}`, notBilledCents: row.notBilledCents, program: row.billsThroughProgram?.name ?? null }] });
  }
  const customers = [...byCustomer.values()];
  const title = from === 'program' ? 'Jobs that bill through a program' : 'Invoice from Pulse';
  return (
    <Page title={title} subtitle={from === 'program' ? 'These jobs are invoiced from their program, so the work is billed once.' : 'Work done in Pulse and not billed yet, by customer. A draft gets one line per job.'} actions={allInvoices}>
      {ready === null ? (
        <EmptyState title="KitStak Pulse is not connected" description="Pulse work shows here once this workspace has KitStak Pulse. You can type an invoice by hand now." illustration="board" actions={<ButtonLink href={routes.newInvoice()}>Type an invoice</ButtonLink>} />
      ) : customers.length === 0 ? (
        <EmptyState title="Nothing waiting to be invoiced" description="Every Pulse job with a customer is billed up to date." illustration="board" actions={<ButtonLink href={routes.invoices()}>Open Invoices</ButtonLink>} />
      ) : (
        <PulseWorkPicker customers={customers} />
      )}
    </Page>
  );
}
