/**
 * Ledger operations as a platform API token may run them. An edit is a patch here: the screens' own
 * saves clear the fields a form leaves out, so the rest is filled in from what Ledger has. The patch
 * schemas are written out, because the form schemas turn a missing field into an empty one. They run
 * inside the write's transaction, so the check and the write see the same rows.
 */
import 'server-only';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import { listChart } from '@/server/domain/chart';
import { getCustomer, listCustomers } from '@/server/domain/customers';
import { getInvoiceDetail, INVOICE_TABS, listInvoices } from '@/server/domain/invoice-reads';
import { listItems } from '@/server/domain/items';
import { getJournalEntry, listJournal } from '@/server/domain/journal';
import { trialBalance } from '@/server/domain/reports';
import { listTaxRates } from '@/server/domain/tax-rates';
import { listPaymentTerms } from '@/server/domain/terms';
import { getVendor, listVendors } from '@/server/domain/vendors';
import { DomainError, forbidden, notFound } from '@/server/errors';
import { TERMS_KINDS } from '@/lib/ledger-enums';
import { ratePctText } from '@/server/csv/cells';
import { operation } from '@/server/operations/_operation';
import { createInvoiceDraftOperation, invoiceSchema } from '@/server/operations/invoices';
import { updateCustomerOperation, updateVendorOperation } from '@/server/operations/parties';
import {
  updateAccountOperation,
  updateItemOperation,
  updateTaxRateOperation,
  updateTermsOperation,
} from '@/server/operations/setup-lists';

/** Records one `*_many` call may write: all of them or none. */
export const MAX_MANY = 50;

const id = z.uuid();
const version = z.number().int().min(0);
const none = z.object({});
const archivedOnly = z.object({ archived: z.boolean().optional() });
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01.');
const text = (max: number) => z.string().trim().max(max);

function one<T extends { readonly id: string }>(rows: readonly T[], wanted: string, what: string): T {
  const row = rows.find((entry) => entry.id === wanted);
  if (!row) throw notFound(what);
  return row;
}

/** Zod keeps a field that was sent as undefined; a spread would wipe what is there. */
function given<T extends Record<string, unknown>>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/* ---------------------------------------------------------------- reads */

export const accountsList = operation(archivedOnly, (data, ctx) => listChart(ctx, data));
export const itemsList = operation(archivedOnly, (data, ctx) => listItems(ctx, data));
export const taxRatesList = operation(archivedOnly, (data, ctx) => listTaxRates(ctx, data));
export const termsList = operation(archivedOnly, (data, ctx) => listPaymentTerms(ctx, data));
export const customersList = operation(none, (_data, ctx) => listCustomers(ctx));
export const customersGet = operation(z.object({ id }), (data, ctx) => getCustomer(ctx, data.id));
export const vendorsList = operation(archivedOnly, (data, ctx) => listVendors(ctx, data));
export const vendorsGet = operation(z.object({ id }), (data, ctx) => getVendor(ctx, data.id));

export const invoicesList = operation(
  z.object({
    tab: z.enum(INVOICE_TABS).optional(),
    q: text(80).optional(),
    customerId: id.optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  (data, ctx) => listInvoices(ctx, { ...data, tab: data.tab ?? 'open' }),
);

/** The document and what was posted and applied. Not the emails, the timeline or who opened the link. */
export const invoicesGet = operation(z.object({ ref: text(80).min(1) }), async (data, ctx) => {
  const found = await getInvoiceDetail(ctx, data.ref);
  if (!found) throw notFound('That invoice');
  const { orgId: _org, shop: _shop, ...doc } = found.doc;
  void _org;
  void _shop;
  return {
    ...doc,
    daysPastDue: found.daysPastDue,
    entries: found.entries,
    applications: found.applications,
    creditNotes: found.creditNotes,
    monthClosed: found.monthClosed,
  };
});

export const journalList = operation(
  z.object({
    from: iso.optional(),
    to: iso.optional(),
    source: text(40).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  (data, ctx) => listJournal(ctx, data),
);
export const journalGet = operation(z.object({ ref: text(80).min(1) }), async (data, ctx) => {
  const entry = await getJournalEntry(ctx, data.ref);
  if (!entry) throw notFound('That entry');
  return entry;
});
export const trialBalanceRead = operation(z.object({ asOf: iso.optional() }), (data, ctx) =>
  trialBalance(ctx, data.asOf ?? null),
);

/* ---------------------------------------------------------------- customers (core.customers, shared with every app) */

const addressPatch = z
  .object({
    line1: text(200).optional(),
    city: text(120).optional(),
    region: text(120).optional(),
    postalCode: text(40).optional(),
    country: text(80).optional(),
  })
  .nullable();

/** Ledger's own settings of a customer. Its name and phone belong to every app, so a person changes those. */
const customerPatch = z.object({
  billingContactName: text(200).nullable().optional(),
  billingEmails: z.array(z.email('That is not an email address.').max(200)).max(10).optional(),
  billingAddress: addressPatch.optional(),
  termsId: id.nullable().optional(),
  defaultTaxRateId: id.nullable().optional(),
  taxExempt: z.boolean().optional(),
  exemptionNote: text(500).nullable().optional(),
  remindersEnabled: z.boolean().optional(),
  notes: text(2000).nullable().optional(),
});

export const NO_NEW_EMAILS =
  'This customer already has invoices that were sent. An API token cannot change where their invoices go: do that in Ledger.';

export const updateOneCustomer = operation(
  z.object({ id, version, patch: customerPatch }),
  async (data, ctx) => {
    const now = await getCustomer(ctx, data.id);
    // A changed address would get the next invoice a person sends, so it is a person's change once one went out.
    const emails = data.patch.billingEmails;
    if (
      emails !== undefined &&
      emails
        .map((email) => email.trim().toLowerCase())
        .sort()
        .join() !== [...now.billingEmails].sort().join()
    ) {
      const sent = (await listInvoices(ctx, { tab: 'all', customerId: data.id, limit: 500 })).rows.some(
        (row) => row.status !== 'draft',
      );
      if (sent) throw forbidden(NO_NEW_EMAILS);
    }
    await updateCustomerOperation.run(
      {
        id: data.id,
        version: data.version,
        code: now.code,
        name: now.name,
        phone: now.phone,
        billingContactName: now.billingContactName,
        billingEmails: [...now.billingEmails],
        billingAddress: now.billingAddress,
        termsId: now.termsId,
        defaultTaxRateId: now.defaultTaxRateId,
        taxExempt: now.taxExempt,
        exemptionNote: now.exemptionNote,
        remindersEnabled: now.remindersEnabled,
        notes: now.notes,
        ...given(data.patch),
      },
      ctx,
    );
    return getCustomer(ctx, data.id);
  },
);

/** One after another, in the write's one transaction: all of them or none. */
async function each<D, T>(
  entries: readonly D[],
  run: (data: D, ctx: DomainContext) => Promise<T>,
  ctx: DomainContext,
): Promise<T[]> {
  const saved: T[] = [];
  for (const [index, entry] of entries.entries()) {
    try {
      saved.push(await run(entry, ctx));
    } catch (error: unknown) {
      throw error instanceof DomainError
        ? new DomainError(
            error.code,
            `Entry ${index + 1}: ${error.message}`,
            error.fields && { ...error.fields },
          )
        : error;
    }
  }
  return saved;
}

export const updateManyCustomers = operation(
  z.object({ entries: z.array(updateOneCustomer.schema).min(1).max(MAX_MANY) }),
  (data, ctx) => each(data.entries, updateOneCustomer.run, ctx),
);

/* ---------------------------------------------------------------- vendors (core.vendors, shared with Crew) */

const VENDOR_SHARED = ['name', 'email', 'phone', 'address', 'notes'] as const;
const vendorPatch = z.object({
  name: text(200).min(1).optional(),
  email: z.email('That is not an email address.').nullable().optional(),
  phone: text(60).nullable().optional(),
  address: addressPatch.optional(),
  notes: text(2000).nullable().optional(),
  termsId: id.nullable().optional(),
  defaultAccountId: id.nullable().optional(),
  tracks1099: z.boolean().optional(),
  w9OnFile: z.boolean().optional(),
});

export const updateOneVendor = operation(z.object({ id, version, patch: vendorPatch }), async (data, ctx) => {
  const now = await getVendor(ctx, data.id);
  const foreign = now.kinds.some((kind) => !now.ledgerKinds.includes(kind));
  if (foreign && VENDOR_SHARED.some((field) => data.patch[field] !== undefined)) {
    throw forbidden(
      'Another app uses this vendor too. An API token can change its terms, account and tax settings only: change the rest in Ledger.',
    );
  }
  await updateVendorOperation.run(
    {
      id: data.id,
      version: data.version,
      name: now.name,
      kinds: [...now.kinds],
      email: now.email,
      phone: now.phone,
      address: now.address,
      notes: now.notes,
      termsId: now.termsId,
      defaultAccountId: now.defaultAccountId,
      tracks1099: now.tracks1099,
      w9OnFile: now.w9OnFile,
      ...given(data.patch),
    },
    ctx,
  );
  return getVendor(ctx, data.id);
});

/* ---------------------------------------------------------------- items, tax rates, terms, accounts */

/** Live first, then archived: an edit works on either, as on the screen. */
async function anyOf<T extends { readonly id: string }>(
  list: (options: { archived: boolean }) => Promise<readonly T[]>,
  wanted: string,
  what: string,
): Promise<T> {
  const live = (await list({ archived: false })).find((row) => row.id === wanted);
  return live ?? one(await list({ archived: true }), wanted, what);
}

export const updateOneItem = operation(
  z.object({
    id,
    version,
    patch: z.object({
      code: text(40).min(1).optional(),
      name: text(200).min(1).optional(),
      description: text(2000).nullable().optional(),
      unitLabel: text(40).nullable().optional(),
      defaultPrice: text(20).nullable().optional(),
      accountId: id.optional(),
      taxRateId: id.nullable().optional(),
    }),
  }),
  async (data, ctx) => {
    const read = () => anyOf((options) => listItems(ctx, options), data.id, 'That item');
    const { code, name, description, unitLabel, defaultPrice, accountId, taxRateId } = await read();
    await updateItemOperation.run(
      {
        id: data.id,
        version: data.version,
        code,
        name,
        description,
        unitLabel,
        defaultPrice,
        accountId,
        taxRateId,
        ...given(data.patch),
      },
      ctx,
    );
    return read();
  },
);

export const updateOneTaxRate = operation(
  z.object({
    id,
    version,
    patch: z.object({
      name: text(120).min(1).optional(),
      ratePct: text(12).min(1).optional(),
      accountId: id.optional(),
      agency: text(200).nullable().optional(),
    }),
  }),
  async (data, ctx) => {
    const read = () => anyOf((options) => listTaxRates(ctx, options), data.id, 'That tax rate');
    const { name, rateMillionths, accountId, agency } = await read();
    const ratePct = ratePctText(rateMillionths);
    await updateTaxRateOperation.run(
      { id: data.id, version: data.version, name, ratePct, accountId, agency, ...given(data.patch) },
      ctx,
    );
    return read();
  },
);

export const updateOneTerms = operation(
  z.object({
    id,
    version,
    patch: z.object({
      name: text(80).min(1).optional(),
      kind: z.enum(TERMS_KINDS).optional(),
      days: z.number().int().nullable().optional(),
      dayOfMonth: z.number().int().nullable().optional(),
    }),
  }),
  async (data, ctx) => {
    const read = () => anyOf((options) => listPaymentTerms(ctx, options), data.id, 'Those terms');
    const { name, kind, days, dayOfMonth } = await read();
    await updateTermsOperation.run(
      { id: data.id, version: data.version, name, kind, days, dayOfMonth, ...given(data.patch) },
      ctx,
    );
    return read();
  },
);

/** Not its type: that moves what was posted to another part of the reports, so a person changes it. */
export const updateOneAccount = operation(
  z.object({
    id,
    version,
    patch: z.object({
      number: text(20).min(1).optional(),
      name: text(200).min(1).optional(),
      parentId: id.nullable().optional(),
      description: text(2000).nullable().optional(),
    }),
  }),
  async (data, ctx) => {
    const read = () => anyOf((options) => listChart(ctx, options), data.id, 'That account');
    const { number, name, type, subtype, parentId, description, pulseCostCategory } = await read();
    await updateAccountOperation.run(
      {
        id: data.id,
        version: data.version,
        number,
        name,
        type,
        subtype,
        parentId,
        description,
        pulseCostCategory,
        ...given(data.patch),
      },
      ctx,
    );
    return read();
  },
);

/* ---------------------------------------------------------------- invoice drafts */

/** An invoice draft, never a credit note. It answers what Ledger worked out: lines, tax, total, due date. */
export const createInvoiceDraft = operation(invoiceSchema, async (data, ctx) => {
  const made = await createInvoiceDraftOperation.run({ ...data, kind: 'invoice' }, ctx);
  return invoicesGet.run({ ref: made.id }, ctx);
});
