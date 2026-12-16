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
import { requirePermission, type Permission } from '@/server/request-permission';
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
  permission: Permission,
  op: Operation<S, T>,
  options: AgentWriteOptions<z.output<S>> = {},
): Action =>
  agentAction<DomainContext, z.output<S>>('write', (ctx) => requirePermission(ctx, permission), op, options);
const read = <S extends z.ZodType, T>(permission: Permission, op: Operation<S, T>): Action =>
  agentAction<DomainContext, z.output<S>>('read', (ctx) => requirePermission(ctx, permission), op);

export const AGENT_ACTIONS: Readonly<Record<string, Action>> = {
  // Reads: as the token's owner, never more.
  'accounts.list': read('role', accountsList),
  'items.list': read('role', itemsList),
  'tax_rates.list': read('role', taxRatesList),
  'terms.list': read('role', termsList),
  'customers.list': read('role', customersList),
  'customers.get': read('role', customersGet),
  'vendors.list': read('role', vendorsList),
  'vendors.get': read('role', vendorsGet),
  'invoices.list': read('money:read', invoicesList),
  'invoices.get': read('money:read', invoicesGet),
  'journal.list': read('money:read', journalList),
  'journal.get': read('money:read', journalGet),
  'reports.trial_balance': read('money:read', trialBalanceRead),
  'imports.template': read('import:run', importTemplate),
  'imports.get': read('import:run', importGet),
  'imports.rows': read('import:run', importRows),

  // Setup
  'accounts.create': write('settings:manage', createAccountOperation, {
    refuse: (data) => (data.pulseCostCategory === null ? null : NO_LINKS),
  }),
  'accounts.update': write('settings:manage', updateOneAccount),
  'items.create': write('settings:manage', createItemOperation),
  'items.update': write('settings:manage', updateOneItem),
  'tax_rates.create': write('settings:manage', createTaxRateOperation),
  'tax_rates.update': write('settings:manage', updateOneTaxRate),
  'terms.create': write('settings:manage', createTermsOperation),
  'terms.update': write('settings:manage', updateOneTerms),

  // Customers and vendors
  'customers.create': write('invoice:write', createCustomerOperation),
  'customers.update': write('invoice:write', updateOneCustomer),
  'customers.update_many': write('invoice:write', updateManyCustomers, {
    records: (data) => data.entries.length,
  }),
  'vendors.create': write('bill:enter', createVendorOperation, {
    refuse: (data) => (data.kinds.includes('temp_agency') ? NO_TEMP_AGENCY : null),
  }),
  'vendors.update': write('bill:enter', updateOneVendor),

  // A draft posts nothing and reaches nobody
  'invoices.create_draft': write('invoice:write', createInvoiceDraft, {
    records: (data) => Math.ceil(data.lines.length / ROWS_PER_RECORD),
  }),

  // The setup imports
  'imports.check': write('import:run', importCheck, {
    records: (data) => Math.ceil(data.rows.length / ROWS_PER_RECORD),
    timeoutSeconds: IMPORT_TIMEOUT_SECONDS,
  }),
  'imports.commit': write('import:run', importCommit, { timeoutSeconds: IMPORT_TIMEOUT_SECONDS }),
  'imports.discard': write('import:run', importDiscard),
};
