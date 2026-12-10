/** Ledger read tools. They go through the Ledger agent endpoint as the token's owner, and show what that person may see. */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  dollarsText,
  LedgerLookup,
  ratePercent,
  type LedgerAccount,
  type LedgerApi,
  type LedgerCustomer,
  type LedgerItem,
  type LedgerTaxRate,
  type LedgerTerms,
  type LedgerVendor,
} from './ledger-api.js';
import { brief, dayArg, namedArg } from './pulse-values.js';
import { answer, READ } from './write-run.js';

export const shownAccount = (account: LedgerAccount) =>
  brief({
    number: account.number,
    name: account.name,
    type: account.type,
    subtype: account.subtype,
    parent: account.parentNumber,
    used_by_ledger: account.systemKey,
    description: account.description,
  });
export const shownItem = (item: LedgerItem) =>
  brief({
    code: item.code,
    name: item.name,
    description: item.description,
    unit: item.unitLabel,
    price: item.defaultPrice,
    account: item.accountLabel,
    tax_rate: item.taxRateName,
  });
export const shownTaxRate = (rate: LedgerTaxRate) =>
  brief({
    name: rate.name,
    percent: ratePercent(rate.rateMillionths),
    account: rate.accountLabel,
    agency: rate.agency,
    in_use: rate.inUse || null,
  });
export const shownTerms = (terms: LedgerTerms) =>
  brief({
    name: terms.name,
    kind: terms.kind,
    days: terms.days,
    day_of_month: terms.dayOfMonth,
    default: terms.isDefault || null,
  });
export const shownCustomer = (customer: LedgerCustomer) =>
  brief({
    code: customer.code,
    name: customer.name,
    status: customer.status,
    phone: customer.phone,
    invoice_contact: customer.billingContactName,
    invoice_emails: customer.billingEmails.length > 0 ? customer.billingEmails : null,
    address: customer.billingAddress,
    terms: customer.termsName,
    tax_rate: customer.taxRateName,
    tax_exempt: customer.taxExempt || null,
    exemption_note: customer.exemptionNote,
    reminders: customer.remindersEnabled,
    notes: customer.notes,
    set_up_in_ledger: customer.hasProfile,
  });
export const shownVendor = (vendor: LedgerVendor) =>
  brief({
    name: vendor.name,
    kinds: vendor.kinds.join(', '),
    also_used_by: vendor.kinds.some((kind) => !vendor.ledgerKinds.includes(kind)) ? 'other apps' : null,
    email: vendor.email,
    phone: vendor.phone,
    address: vendor.address,
    terms: vendor.termsName,
    account: vendor.defaultAccountLabel,
    tracks_1099: vendor.tracks1099 || null,
    w9_on_file: vendor.w9OnFile || null,
    notes: vendor.notes,
  });

export interface InvoiceInfo {
  readonly id: string;
  readonly kind: string;
  readonly number: string | null;
  readonly status: string;
  readonly issueDate: string;
  readonly dueDate: string | null;
  readonly termsName: string | null;
  readonly poNumber: string | null;
  readonly memo: string | null;
  readonly subtotalCents: string;
  readonly taxCents: string;
  readonly totalCents: string;
  readonly balanceCents: string;
  readonly customer: { readonly code: string; readonly name: string };
  readonly lines: readonly {
    readonly itemCode: string | null;
    readonly description: string;
    readonly quantity: string;
    readonly unitPrice: string;
    readonly amountCents: string;
    readonly taxRateName: string | null;
    readonly taxCents: string;
    readonly accountLabel: string;
  }[];
  readonly entries?: readonly { readonly number: string; readonly entryDate: string }[];
  readonly monthClosed?: boolean;
}

/** One invoice without its draft id, so a dry run and its save read the same. */
export const shownInvoice = (invoice: InvoiceInfo) =>
  brief({
    number: invoice.number ?? 'draft',
    kind: invoice.kind,
    status: invoice.status,
    customer: `${invoice.customer.name} (${invoice.customer.code})`,
    date: invoice.issueDate,
    due: invoice.dueDate,
    terms: invoice.termsName,
    po_number: invoice.poNumber,
    memo: invoice.memo,
    subtotal: dollarsText(invoice.subtotalCents),
    tax: dollarsText(invoice.taxCents),
    total: dollarsText(invoice.totalCents),
    balance: dollarsText(invoice.balanceCents),
    lines: invoice.lines.map((line) =>
      brief({
        item: line.itemCode,
        description: line.description,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        amount: dollarsText(line.amountCents),
        tax_rate: line.taxRateName,
        tax: line.taxRateName && dollarsText(line.taxCents),
        account: line.accountLabel,
      }),
    ),
    journal_entries: invoice.entries?.length
      ? invoice.entries.map((entry) => `${entry.number} ${entry.entryDate}`)
      : null,
    note:
      invoice.monthClosed && invoice.status === 'draft'
        ? 'Its date is in a closed month, so it cannot be sent with this date.'
        : null,
  });

interface EntryInfo {
  readonly number: string;
  readonly entryDate: string;
  readonly sourceType: string;
  readonly sourceLabel: string | null;
  readonly memo: string | null;
  readonly totalCents: string;
  readonly reversesNumber: string | null;
  readonly lines?: readonly {
    readonly accountNumber: string;
    readonly accountName: string;
    readonly debitCents: string;
    readonly creditCents: string;
    readonly customerName: string | null;
    readonly memo: string | null;
  }[];
}

const shownEntry = (entry: EntryInfo) =>
  brief({
    number: entry.number,
    date: entry.entryDate,
    source: entry.sourceType,
    document: entry.sourceLabel,
    memo: entry.memo,
    total: dollarsText(entry.totalCents),
    reverses: entry.reversesNumber,
  });

const limitArg = z.number().int().min(1).max(500).optional().describe('Default 100.');

export function registerLedgerReadTools(server: McpServer, api: LedgerApi): void {
  server.registerTool(
    'ledger_get_setup',
    {
      title: 'Get Ledger setup',
      description:
        'The chart of accounts, items, tax rates and payment terms of this organization in Ledger. Read this before you write to Ledger.',
      inputSchema: {},
      annotations: READ,
    },
    () =>
      answer(async () => {
        const look = new LedgerLookup(api);
        const [accounts, items, rates, terms] = await Promise.all([
          look.accounts(),
          look.items(),
          look.taxRates(),
          look.terms(),
        ]);
        return {
          accounts: accounts.map(shownAccount),
          items: items.map(shownItem),
          tax_rates: rates.map(shownTaxRate),
          terms: terms.map(shownTerms),
        };
      }),
  );

  server.registerTool(
    'ledger_list_customers',
    {
      title: 'List Ledger customers',
      description:
        'Customers with their invoice settings in Ledger. set_up_in_ledger false: the customer is in KitStak, with no Ledger settings yet.',
      inputSchema: {
        search: z.string().trim().min(1).max(120).optional().describe('Part of a code or a name.'),
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const wanted = args.search?.toLowerCase();
        const found = (await new LedgerLookup(api).customers()).filter(
          (customer) =>
            !wanted ||
            customer.code.toLowerCase().includes(wanted) ||
            customer.name.toLowerCase().includes(wanted),
        );
        return { customers: found.map(shownCustomer) };
      }),
  );

  server.registerTool(
    'ledger_list_vendors',
    {
      title: 'List Ledger vendors',
      description: 'Vendors in Ledger.',
      inputSchema: { search: z.string().trim().min(1).max(120).optional().describe('Part of a name.') },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const wanted = args.search?.toLowerCase();
        return {
          vendors: (await new LedgerLookup(api).vendors())
            .filter((vendor) => !wanted || vendor.name.toLowerCase().includes(wanted))
            .map(shownVendor),
        };
      }),
  );

  server.registerTool(
    'ledger_list_invoices',
    {
      title: 'List Ledger invoices',
      description: 'Invoices and credit notes in Ledger. Default: open ones, the most overdue first.',
      inputSchema: {
        show: z.enum(['open', 'drafts', 'paid', 'credit-notes', 'all']).optional(),
        search: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .optional()
          .describe('Part of a number, a customer name or a PO number.'),
        customer: namedArg('Customer').optional(),
        limit: limitArg,
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const found = await api.read<{
          rows: readonly {
            kind: string;
            number: string | null;
            status: string;
            customerName: string;
            issueDate: string;
            dueDate: string | null;
            daysPastDue: number | null;
            totalCents: string;
            balanceCents: string;
            overdue: boolean;
            id: string;
          }[];
          counts: unknown;
        }>('invoices.list', {
          tab: args.show,
          q: args.search,
          customerId: args.customer && (await new LedgerLookup(api).customer(args.customer)).id,
          limit: args.limit ?? 100,
        });
        return {
          counts: found.counts,
          invoices: found.rows.map((row) =>
            brief({
              number: row.number ?? `draft ${row.id}`,
              kind: row.kind === 'invoice' ? null : row.kind,
              status: row.status,
              customer: row.customerName,
              date: row.issueDate,
              due: row.dueDate,
              days_past_due: row.overdue ? row.daysPastDue : null,
              total: dollarsText(row.totalCents),
              balance: dollarsText(row.balanceCents),
            }),
          ),
        };
      }),
  );

  server.registerTool(
    'ledger_get_invoice',
    {
      title: 'Get one Ledger invoice',
      description: 'One invoice or credit note with its lines, by number (INV-1042) or by the id of a draft.',
      inputSchema: { invoice: z.string().trim().min(1).max(80) },
      annotations: READ,
    },
    (args) =>
      answer(async () => shownInvoice(await api.read<InvoiceInfo>('invoices.get', { ref: args.invoice }))),
  );

  server.registerTool(
    'ledger_list_journal',
    {
      title: 'List Ledger journal entries',
      description: 'Entries in the books, newest first.',
      inputSchema: {
        from: dayArg.optional(),
        to: dayArg.optional(),
        source: z.enum(['invoice', 'credit_note', 'manual']).optional(),
        limit: limitArg,
      },
      annotations: READ,
    },
    (args) =>
      answer(async () => ({
        entries: (
          await api.read<readonly EntryInfo[]>('journal.list', { ...args, limit: args.limit ?? 100 })
        ).map(shownEntry),
      })),
  );

  server.registerTool(
    'ledger_get_journal_entry',
    {
      title: 'Get one Ledger journal entry',
      description: 'One entry with its lines, by number (JE-42).',
      inputSchema: { entry: z.string().trim().min(1).max(80) },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const entry = await api.read<EntryInfo>('journal.get', { ref: args.entry });
        const side = (cents: string) => (cents === '0' ? null : dollarsText(cents));
        return {
          ...shownEntry(entry),
          lines: (entry.lines ?? []).map((line) =>
            brief({
              account: `${line.accountNumber} ${line.accountName}`,
              debit: side(line.debitCents),
              credit: side(line.creditCents),
              customer: line.customerName,
              memo: line.memo,
            }),
          ),
        };
      }),
  );

  server.registerTool(
    'ledger_trial_balance',
    {
      title: 'Get the Ledger trial balance',
      description: 'The balance of every account with entries, through a day. Default: today.',
      inputSchema: { as_of: dayArg.optional() },
      annotations: READ,
    },
    (args) =>
      answer(async () => {
        const found = await api.read<{
          asOf: string;
          rows: readonly {
            number: string;
            name: string;
            type: string;
            debitCents: string;
            creditCents: string;
          }[];
          totalDebitCents: string;
          totalCreditCents: string;
          balanced: boolean;
        }>('reports.trial_balance', { asOf: args.as_of });
        return {
          as_of: found.asOf,
          balanced: found.balanced,
          total_debit: dollarsText(found.totalDebitCents),
          total_credit: dollarsText(found.totalCreditCents),
          accounts: found.rows.map((row) =>
            brief({
              account: `${row.number} ${row.name}`,
              type: row.type,
              debit: row.debitCents === '0' ? null : dollarsText(row.debitCents),
              credit: row.creditCents === '0' ? null : dollarsText(row.creditCents),
            }),
          ),
        };
      }),
  );
}
