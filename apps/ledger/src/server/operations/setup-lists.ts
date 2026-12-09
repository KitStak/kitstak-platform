/** The item, tax rate, terms and account operations that both the screens and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createAccount, updateAccount } from '@/server/domain/chart';
import { createItem, updateItem } from '@/server/domain/items';
import { createTaxRate, updateTaxRate } from '@/server/domain/tax-rates';
import { createTerms, updateTerms } from '@/server/domain/terms';
import { priceForDb, readPrice, readRatePct } from '@/server/csv/cells';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, PULSE_COST_CATEGORIES, TERMS_KINDS } from '@/lib/ledger-enums';
import { DomainError } from '@/server/errors';
import { operation } from './_operation';

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  text(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));
const optionalId = z
  .uuid()
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const versioned = { id: z.uuid(), version: z.number().int().min(0) };

/* ------------------------------------------------------------------------------- items */

const itemSchema = z.object({
  code: text(40).min(1, 'Give the item a code.'),
  name: text(200).min(1, 'Give the item a name.'),
  description: optionalText(2000),
  unitLabel: optionalText(40),
  /** Typed price, like 18.50. Blank for none. */
  defaultPrice: optionalText(20),
  accountId: z.uuid('Pick the revenue account.'),
  taxRateId: optionalId,
});

function itemInput(data: z.output<typeof itemSchema>) {
  let price: string | null = null;
  if (data.defaultPrice) {
    const read = readPrice(data.defaultPrice);
    if (!read.ok) throw new DomainError('VALIDATION', read.message, { defaultPrice: read.message });
    price = priceForDb(read.value);
  }
  return { ...data, defaultPrice: price };
}

export const createItemOperation = operation(itemSchema, async (data, ctx) => ({
  id: await createItem(ctx, itemInput(data)),
}));
export const updateItemOperation = operation(itemSchema.extend(versioned), ({ id, version, ...rest }, ctx) =>
  updateItem(ctx, id, itemInput(rest), version),
);

/* --------------------------------------------------------------------------- tax rates */

const taxSchema = z.object({
  name: text(120).min(1, 'Give the rate a name.'),
  /** Typed percent, like 8.25. */
  ratePct: text(12).min(1, 'Give the rate, like 8.25.'),
  accountId: optionalId,
  agency: optionalText(200),
});

function taxInput(data: z.output<typeof taxSchema>) {
  const read = readRatePct(data.ratePct);
  if (!read.ok) throw new DomainError('VALIDATION', read.message, { ratePct: read.message });
  return { name: data.name, rateMillionths: read.value, accountId: data.accountId, agency: data.agency };
}

export const createTaxRateOperation = operation(taxSchema, async (data, ctx) => ({
  id: await createTaxRate(ctx, taxInput(data)),
}));
export const updateTaxRateOperation = operation(
  taxSchema.extend(versioned),
  ({ id, version, ...rest }, ctx) => updateTaxRate(ctx, id, taxInput(rest), version),
);

/* ------------------------------------------------------------------------------- terms */

const wholeOrNull = z
  .union([z.number().int(), z.string().trim()])
  .nullable()
  .optional()
  .transform((value, issue) => {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(n)) {
      issue.addIssue({ code: 'custom', message: 'Give a whole number.' });
      return z.NEVER;
    }
    return n;
  });

const termsSchema = z.object({
  name: text(80).min(1, 'Give the terms a name.'),
  kind: z.enum(TERMS_KINDS),
  days: wholeOrNull,
  dayOfMonth: wholeOrNull,
});

export const createTermsOperation = operation(termsSchema, async (data, ctx) => ({
  id: await createTerms(ctx, data),
}));
export const updateTermsOperation = operation(
  termsSchema.extend(versioned),
  ({ id, version, ...rest }, ctx) => updateTerms(ctx, id, rest, version),
);

/* ---------------------------------------------------------------------------- accounts */

const accountSchema = z.object({
  number: text(20).min(1, 'Give the account a number.'),
  name: text(200).min(1, 'Give the account a name.'),
  type: z.enum(ACCOUNT_TYPES),
  subtype: z.enum(ACCOUNT_SUBTYPES),
  parentId: optionalId,
  description: optionalText(2000),
  pulseCostCategory: z
    .enum(PULSE_COST_CATEGORIES)
    .nullable()
    .optional()
    .transform((value) => value ?? null),
});

export const createAccountOperation = operation(accountSchema, async (data, ctx) => ({
  id: await createAccount(ctx, data),
}));
export const updateAccountOperation = operation(
  accountSchema.extend(versioned),
  ({ id, version, ...rest }, ctx) => updateAccount(ctx, id, rest, version),
);
