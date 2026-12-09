/**
 * The only actions a platform API token can run in Ledger (docs/integration/AGENT_WRITE_API.md sections
 * 3 and 13). Each write is an operation a screen already has; nothing else is reachable. The list is
 * frozen in `actions.test.ts`.
 *
 * Left out on purpose: everything that posts to the books or takes it back (sending an invoice, editing
 * a sent one, voiding, credit notes and applying them, manual entries, reversals), everything that
 * reaches a customer (sending, view links), recurring invoices, changing or deleting a draft, roles,
 * settings, defaults, source mappings, and archiving.
 */
import 'server-only';
import { agentAction, type AgentAction, type AgentWriteOptions } from '@kitstak/db/agent-endpoint';
import type { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import type { Operation } from '@/server/operations/_operation';
import { createCustomerOperation, createVendorOperation } from '@/server/operations/parties';
import {
  createAccountOperation,
  createItemOperation,
  createTaxRateOperation,
  createTermsOperation,
} from '@/server/operations/setup-lists';
import {
  accountsList,
  createInvoiceDraft,
  customersGet,
  customersList,
  invoicesGet,
  invoicesList,
  itemsList,
  journalGet,
  journalList,
  taxRatesList,
  termsList,
  trialBalanceRead,
  updateManyCustomers,
  updateOneAccount,
  updateOneCustomer,
  updateOneItem,
  updateOneTaxRate,
  updateOneTerms,
  updateOneVendor,
  vendorsGet,
  vendorsList,
} from './guarded';
import {
  IMPORT_TIMEOUT_SECONDS,
  importCheck,
  importCommit,
  importDiscard,
  importGet,
  importRows,
  importTemplate,
} from './imports';
import { NO_LINKS, NO_TEMP_AGENCY } from './words';

/** Raw import rows are staged, not saved, so they count for less against the limit. */
const ROWS_PER_RECORD = 10;

type Action = AgentAction<DomainContext>;
const write = <S extends z.ZodType, T>(
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action => agentAction<DomainContext, z.output<S>>('write', op, options);
const read = <S extends z.ZodType, T>(op: Operation<S, T>): Action =>
  agentAction<DomainContext, z.output<S>>('read', op);

export const AGENT_ACTIONS: Readonly<Record<string, Action>> = {
  // Reads: as the token's owner, never more.
  'accounts.list': read(accountsList),
  'items.list': read(itemsList),
  'tax_rates.list': read(taxRatesList),
  'terms.list': read(termsList),
  'customers.list': read(customersList),
  'customers.get': read(customersGet),
  'vendors.list': read(vendorsList),
  'vendors.get': read(vendorsGet),
  'invoices.list': read(invoicesList),
  'invoices.get': read(invoicesGet),
  'journal.list': read(journalList),
  'journal.get': read(journalGet),
  'reports.trial_balance': read(trialBalanceRead),
  'imports.template': read(importTemplate),
  'imports.get': read(importGet),
  'imports.rows': read(importRows),

  // Setup
  'accounts.create': write(createAccountOperation, {
    refuse: (data) => (data.pulseCostCategory === null ? null : NO_LINKS),
  }),
  'accounts.update': write(updateOneAccount),
  'items.create': write(createItemOperation),
  'items.update': write(updateOneItem),
  'tax_rates.create': write(createTaxRateOperation),
  'tax_rates.update': write(updateOneTaxRate),
  'terms.create': write(createTermsOperation),
  'terms.update': write(updateOneTerms),

  // Customers and vendors
  'customers.create': write(createCustomerOperation),
  'customers.update': write(updateOneCustomer),
  'customers.update_many': write(updateManyCustomers, { records: (data) => data.entries.length }),
  'vendors.create': write(createVendorOperation, {
    refuse: (data) => (data.kinds.includes('temp_agency') ? NO_TEMP_AGENCY : null),
  }),
  'vendors.update': write(updateOneVendor),

  // A draft posts nothing and reaches nobody
  'invoices.create_draft': write(createInvoiceDraft, {
    records: (data) => Math.ceil(data.lines.length / ROWS_PER_RECORD),
  }),

  // The setup imports
  'imports.check': write(importCheck, {
    records: (data) => Math.ceil(data.rows.length / ROWS_PER_RECORD),
    timeoutSeconds: IMPORT_TIMEOUT_SECONDS,
  }),
  'imports.commit': write(importCommit, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.discard': write(importDiscard),
};
