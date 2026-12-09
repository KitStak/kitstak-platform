/**
 * Ledger write tools: accounts, items, tax rates, terms, customers, vendors and invoice drafts. Nothing
 * here posts to the books, sends anything to a customer, or changes a draft or a sent invoice: those
 * stay in Ledger.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  addressArg,
  addressOf,
  decimalText,
  LedgerLookup,
  percentText,
  type LedgerAccount,
  type LedgerApi,
  type LedgerCustomer,
  type LedgerItem,
  type LedgerTaxRate,
  type LedgerTerms,
  type LedgerVendor,
} from './ledger-api.js';
import { optional } from './projects-values.js';
import { amountArg, brief, dayArg, namedArg } from './pulse-values.js';
import {
  shownAccount,
  shownCustomer,
  shownInvoice,
  shownItem,
  shownTaxRate,
  shownTerms,
  shownVendor,
  type InvoiceInfo,
} from './tools-ledger-read.js';
import { assertSome } from './tools-projects-write.js';
import { CHANGE, dryRunArg, Refusal, WRITE, type Runner } from './write-run.js';

const MAX_CUSTOMERS = 50;
const nameArg = z.string().trim().min(1).max(200);
const noteArg = z.string().trim().max(2000).nullable().optional();
const priceArg = amountArg.describe('Dollars, up to 4 decimals.');
const changeArg = (what: string) =>
  namedArg(what).optional().describe(`The ${what.toLowerCase()} to change. Leave it out to make a new one.`);
const emailsArg = z
  .array(z.string().trim().min(3).max(200))
  .max(10)
  .optional()
  .describe('Where invoices go. The whole list: it replaces what is there.');

const customerFields = {
  invoice_contact: z.string().trim().max(200).nullable().optional(),
  invoice_emails: emailsArg,
  address: addressArg,
  terms: namedArg('Terms').nullable().optional(),
  tax_rate: namedArg('Tax rate').nullable().optional(),
  tax_exempt: z.boolean().optional(),
  exemption_note: z.string().trim().max(500).nullable().optional(),
  reminders: z.boolean().optional().describe('Reminder emails for late invoices.'),
  notes: noteArg,
};
type CustomerFields = { [K in keyof typeof customerFields]?: z.infer<(typeof customerFields)[K]> };

const vendorKindArg = z.enum(['supplier', 'carrier', 'landlord', 'utility', 'service', 'other']);

function needNew(values: Readonly<Record<string, unknown>>): void {
  const missing = Object.entries(values).flatMap(([name, value]) => (value === undefined ? [name] : []));
  if (missing.length > 0) throw new Refusal(`A new one needs ${missing.join(', ')}.`);
}

export function registerLedgerSetupTools(server: McpServer, api: LedgerApi, run: Runner): void {
  server.registerTool(
    'ledger_save_account',
    {
      title: 'Add or change a Ledger account',
      description:
        'Add an account to the chart of accounts, or change the number, name, parent or description of one. The type of an account, and its Pulse cost category, are changed in Ledger.',
      inputSchema: {
        change: changeArg('Account'),
        number: z.string().trim().min(1).max(20).optional(),
        name: nameArg.optional(),
        type: z
          .enum(['asset', 'liability', 'equity', 'revenue', 'expense'])
          .optional()
          .describe('New account only.'),
        subtype: z
          .enum([
            'bank',
            'card',
            'undeposited',
            'receivable',
            'unbilled',
            'other_current',
            'fixed',
            'payable',
            'sales_tax',
            'payroll',
            'equity',
            'revenue',
            'cost_of_service',
            'expense',
            'other',
          ])
          .optional()
          .describe('New account only.'),
        parent: namedArg('Account').nullable().optional(),
        description: noteArg,
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_save_account', args, async (save) => {
        const look = new LedgerLookup(api);
        const fields = {
          number: args.number,
          name: args.name,
          parentId: await look.idOf('account', args.parent),
          description: args.description,
        };
        if (!args.change) {
          needNew({ number: args.number, name: args.name, type: args.type, subtype: args.subtype });
          await save((dry) =>
            api.write('accounts.create', { ...fields, type: args.type, subtype: args.subtype }, dry),
          );
          return {
            action: 'made',
            ...brief({ number: args.number, name: args.name, type: args.type, subtype: args.subtype }),
          };
        }
        if (args.type !== undefined || args.subtype !== undefined)
          throw new Refusal('The type of an account is changed in Ledger.');
        assertSome(fields);
        const before = await look.account(args.change);
        const after = await save((dry) =>
          api.write<LedgerAccount>(
            'accounts.update',
            { id: before.id, version: before.version, patch: fields },
            dry,
          ),
        );
        return { action: 'changed', before: shownAccount(before), after: shownAccount(after) };
      }),
  );

  server.registerTool(
    'ledger_save_item',
    {
      title: 'Add or change a Ledger item',
      description:
        'Add something the shop invoices for, or change one. Lines that were written from it stay as they are.',
      inputSchema: {
        change: changeArg('Item'),
        code: z.string().trim().min(1).max(40).optional(),
        name: nameArg.optional(),
        description: noteArg,
        unit: z.string().trim().max(40).nullable().optional(),
        price: priceArg.nullable().optional(),
        account: namedArg('Account').optional().describe('A revenue account, by number or name.'),
        tax_rate: namedArg('Tax rate').nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_save_item', args, async (save) => {
        const look = new LedgerLookup(api);
        const fields = {
          code: args.code,
          name: args.name,
          description: args.description,
          unitLabel: args.unit,
          defaultPrice: optional(args.price, (price) => decimalText(price, 'price')),
          accountId: args.account === undefined ? undefined : (await look.account(args.account)).id,
          taxRateId: await look.idOf('taxRate', args.tax_rate),
        };
        if (!args.change) {
          needNew({ code: args.code, name: args.name, account: args.account });
          await save((dry) => api.write('items.create', fields, dry));
          return {
            action: 'made',
            ...brief({
              code: args.code,
              name: args.name,
              price: fields.defaultPrice,
              account: args.account,
              tax_rate: args.tax_rate,
            }),
          };
        }
        assertSome(fields);
        const before = await look.item(args.change);
        const after = await save((dry) =>
          api.write<LedgerItem>(
            'items.update',
            { id: before.id, version: before.version, patch: fields },
            dry,
          ),
        );
        return { action: 'changed', before: shownItem(before), after: shownItem(after) };
      }),
  );

  server.registerTool(
    'ledger_save_tax_rate',
    {
      title: 'Add or change a Ledger tax rate',
      description:
        'Add a sales tax rate, or change one. A rate that is used on an invoice keeps its percent: add a new one instead.',
      inputSchema: {
        change: changeArg('Tax rate'),
        name: z.string().trim().min(1).max(120).optional(),
        percent: amountArg.optional().describe('Like 8.25.'),
        account: namedArg('Account')
          .optional()
          .describe('A liability account. Default: the sales tax account.'),
        agency: z.string().trim().max(200).nullable().optional(),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_save_tax_rate', args, async (save) => {
        const look = new LedgerLookup(api);
        const fields = {
          name: args.name,
          ratePct: args.percent === undefined ? undefined : percentText(args.percent),
          accountId: args.account === undefined ? undefined : (await look.account(args.account)).id,
          agency: args.agency,
        };
        if (!args.change) {
          needNew({ name: args.name, percent: args.percent });
          await save((dry) => api.write('tax_rates.create', fields, dry));
          return {
            action: 'made',
            ...brief({
              name: args.name,
              percent: fields.ratePct,
              account: args.account,
              agency: args.agency,
            }),
          };
        }
        assertSome(fields);
        const before = await look.taxRate(args.change);
        const after = await save((dry) =>
          api.write<LedgerTaxRate>(
            'tax_rates.update',
            { id: before.id, version: before.version, patch: fields },
            dry,
          ),
        );
        return { action: 'changed', before: shownTaxRate(before), after: shownTaxRate(after) };
      }),
  );

  server.registerTool(
    'ledger_save_terms',
    {
      title: 'Add or change Ledger payment terms',
      description: 'Add payment terms, or change some. Which are the default is changed in Ledger.',
      inputSchema: {
        change: changeArg('Terms'),
        name: z.string().trim().min(1).max(80).optional(),
        kind: z.enum(['due_on_receipt', 'net_days', 'day_of_next_month']).optional(),
        days: z.number().int().min(0).max(365).optional().describe('For net_days.'),
        day_of_month: z.number().int().min(1).max(31).optional().describe('For day_of_next_month.'),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_save_terms', args, async (save) => {
        const fields = { name: args.name, kind: args.kind, days: args.days, dayOfMonth: args.day_of_month };
        if (!args.change) {
          needNew({ name: args.name, kind: args.kind });
          await save((dry) => api.write('terms.create', fields, dry));
          return {
            action: 'made',
            ...brief({ name: args.name, kind: args.kind, days: args.days, day_of_month: args.day_of_month }),
          };
        }
        assertSome(fields);
        const before = await new LedgerLookup(api).termsOf(args.change);
        const after = await save((dry) =>
          api.write<LedgerTerms>(
            'terms.update',
            { id: before.id, version: before.version, patch: fields },
            dry,
          ),
        );
        return { action: 'changed', before: shownTerms(before), after: shownTerms(after) };
      }),
  );
}

export function registerLedgerPartyTools(server: McpServer, api: LedgerApi, run: Runner): void {
  async function customerFieldsOf(look: LedgerLookup, args: CustomerFields) {
    return {
      billingContactName: args.invoice_contact,
      billingEmails: args.invoice_emails,
      billingAddress: addressOf(args.address),
      termsId: await look.idOf('termsOf', args.terms),
      defaultTaxRateId: await look.idOf('taxRate', args.tax_rate),
      taxExempt: args.tax_exempt,
      exemptionNote: args.exemption_note,
      remindersEnabled: args.reminders,
      notes: args.notes,
    };
  }

  server.registerTool(
    'ledger_add_customer',
    {
      title: 'Add a Ledger customer',
      description:
        'Add a customer. Every KitStak app sees a new customer, so look with ledger_list_customers first: one that is in KitStak only needs its settings (ledger_update_customers).',
      inputSchema: {
        code: z.string().trim().min(1).max(40),
        name: nameArg,
        phone: z.string().trim().max(60).optional(),
        ...customerFields,
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('ledger_add_customer', args, async (save) => {
        const look = new LedgerLookup(api);
        const fields = await customerFieldsOf(look, args);
        const body = {
          ...fields,
          code: args.code,
          name: args.name,
          phone: args.phone,
          billingEmails: fields.billingEmails ?? [],
          taxExempt: fields.taxExempt ?? false,
          remindersEnabled: fields.remindersEnabled ?? true,
        };
        await save((dry) => api.write('customers.create', body, dry));
        return {
          action: 'made',
          ...brief({
            code: args.code,
            name: args.name,
            invoice_emails: args.invoice_emails,
            terms: args.terms,
            tax_rate: args.tax_rate,
            tax_exempt: args.tax_exempt,
            reminders: body.remindersEnabled,
          }),
        };
      }),
  );

  server.registerTool(
    'ledger_update_customers',
    {
      title: 'Change Ledger customer settings',
      description: `Change the invoice settings of up to ${MAX_CUSTOMERS} customers: all of them or none. Only the fields you give change, and null clears one. Their code, name and phone belong to every KitStak app and are changed there.`,
      inputSchema: {
        customers: z
          .array(z.object({ customer: namedArg('Customer'), ...customerFields }))
          .min(1)
          .max(MAX_CUSTOMERS),
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_update_customers', args, async (save) => {
        const look = new LedgerLookup(api);
        const before: LedgerCustomer[] = [];
        const entries: { id: string; version: number; patch: Record<string, unknown> }[] = [];
        for (const { customer, ...fields } of args.customers) {
          const current = await look.customer(customer);
          const patch = await customerFieldsOf(look, fields);
          assertSome(patch);
          before.push(current);
          entries.push({ id: current.id, version: current.version, patch });
        }
        if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
          throw new Refusal('The same customer is in the list twice.');
        const after = await save((dry) =>
          api.write<readonly LedgerCustomer[]>('customers.update_many', { entries }, dry),
        );
        return {
          changed: after.length,
          customers: after.map((customer, index) => ({
            before: shownCustomer(before[index]!),
            after: shownCustomer(customer),
          })),
        };
      }),
  );

  const vendorFields = {
    email: z.string().trim().min(3).max(200).nullable().optional(),
    phone: z.string().trim().max(60).nullable().optional(),
    address: addressArg,
    notes: noteArg,
    terms: namedArg('Terms').nullable().optional(),
    account: namedArg('Account').nullable().optional().describe('The account its bills usually go to.'),
    tracks_1099: z.boolean().optional(),
    w9_on_file: z.boolean().optional(),
  };
  type VendorFields = { [K in keyof typeof vendorFields]?: z.infer<(typeof vendorFields)[K]> };
  async function vendorFieldsOf(look: LedgerLookup, args: VendorFields) {
    return {
      email: args.email,
      phone: args.phone,
      address: addressOf(args.address),
      notes: args.notes,
      termsId: await look.idOf('termsOf', args.terms),
      defaultAccountId: await look.idOf('account', args.account),
      tracks1099: args.tracks_1099,
      w9OnFile: args.w9_on_file,
    };
  }

  server.registerTool(
    'ledger_save_vendor',
    {
      title: 'Add or change a Ledger vendor',
      description:
        'Add a vendor, or change one. A temp agency is added in Crew. For a vendor that another app uses too, only its terms, account and tax settings can be changed here.',
      inputSchema: {
        change: changeArg('Vendor'),
        name: nameArg.optional(),
        kinds: z.array(vendorKindArg).max(6).optional().describe('New vendor only.'),
        ...vendorFields,
        dry_run: dryRunArg,
      },
      annotations: CHANGE,
    },
    (args) =>
      run('ledger_save_vendor', args, async (save) => {
        const look = new LedgerLookup(api);
        const fields = { name: args.name, ...(await vendorFieldsOf(look, args)) };
        if (!args.change) {
          needNew({ name: args.name });
          const body = {
            ...fields,
            kinds: args.kinds ?? [],
            tracks1099: args.tracks_1099 ?? false,
            w9OnFile: args.w9_on_file ?? false,
          };
          await save((dry) => api.write('vendors.create', body, dry));
          return {
            action: 'made',
            ...brief({
              name: args.name,
              kinds: args.kinds?.join(', '),
              email: args.email,
              phone: args.phone,
              terms: args.terms,
              account: args.account,
            }),
          };
        }
        if (args.kinds !== undefined) throw new Refusal('The kinds of a vendor are changed in Ledger.');
        assertSome(fields);
        const before = await look.vendor(args.change);
        const after = await save((dry) =>
          api.write<LedgerVendor>(
            'vendors.update',
            { id: before.id, version: before.version, patch: fields },
            dry,
          ),
        );
        return { action: 'changed', before: shownVendor(before), after: shownVendor(after) };
      }),
  );

  server.registerTool(
    'ledger_create_invoice_draft',
    {
      title: 'Write a Ledger invoice draft',
      description:
        'Write a draft invoice. It has no number, posts nothing and goes to nobody until a person sends it in Ledger. A line with an item takes its price, tax rate and account from the item unless given; a tax exempt customer gets no tax. A draft is changed or deleted in Ledger.',
      inputSchema: {
        customer: namedArg('Customer'),
        date: dayArg,
        due: dayArg.optional().describe('Default: from the terms.'),
        terms: namedArg('Terms').optional().describe("Default: the customer's, else the workspace's."),
        po_number: z.string().trim().max(100).optional(),
        memo: z.string().trim().max(2000).optional().describe('The customer sees it.'),
        internal_note: z.string().trim().max(2000).optional(),
        lines: z
          .array(
            z.object({
              item: namedArg('Item').optional(),
              description: z.string().trim().max(1000).optional(),
              quantity: amountArg,
              unit_price: priceArg.optional(),
              account: namedArg('Account').optional().describe('An income account. Needed without an item.'),
              tax_rate: namedArg('Tax rate').nullable().optional().describe('Null: no tax on this line.'),
              service_date: dayArg.optional(),
            }),
          )
          .min(1)
          .max(200),
        dry_run: dryRunArg,
      },
      annotations: WRITE,
    },
    (args) =>
      run('ledger_create_invoice_draft', args, async (save, dryRun) => {
        const look = new LedgerLookup(api);
        const customer = await look.customer(args.customer);
        const lines: unknown[] = [];
        for (const [index, line] of args.lines.entries()) {
          const item = line.item === undefined ? undefined : await look.item(line.item);
          const price = line.unit_price ?? item?.defaultPrice;
          if (price === undefined || price === null)
            throw new Refusal(`Line ${index + 1} needs a unit_price.`);
          const usual = customer.taxExempt ? null : item ? item.taxRateId : customer.defaultTaxRateId;
          lines.push({
            itemId: item?.id,
            description: line.description ?? item?.name ?? '',
            quantity: decimalText(line.quantity, 'quantity'),
            unitPrice: decimalText(price, 'unit price'),
            accountId: line.account === undefined ? undefined : (await look.account(line.account)).id,
            taxRateId: line.tax_rate === undefined ? usual : await look.idOf('taxRate', line.tax_rate),
            serviceDate: line.service_date,
          });
        }
        const body = {
          customerId: customer.id,
          issueDate: args.date,
          dueDate: args.due,
          termsId: await look.idOf('termsOf', args.terms),
          poNumber: args.po_number,
          memo: args.memo,
          internalNote: args.internal_note,
          lines,
        };
        const draft = await save((dry) => api.write<InvoiceInfo>('invoices.create_draft', body, dry));
        return { ...(!dryRun && { draft_id: draft.id }), ...shownInvoice(draft) };
      }),
  );
}
