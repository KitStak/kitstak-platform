'use server';
/** Settings actions for items, tax rates, terms, the chart of accounts and source mappings (SPEC 5.2). */
import { z } from 'zod';
import { setAccountArchived } from '@/server/domain/chart';
import { setItemArchived } from '@/server/domain/items';
import { MAPPING_SOURCES, setMapping } from '@/server/domain/mappings';
import { setTaxRateArchived } from '@/server/domain/tax-rates';
import { setDefaultTerms, setTermsArchived } from '@/server/domain/terms';
import {
  createAccountOperation,
  createItemOperation,
  createTaxRateOperation,
  createTermsOperation,
  updateAccountOperation,
  updateItemOperation,
  updateTaxRateOperation,
  updateTermsOperation,
} from '@/server/operations/setup-lists';
import { runAction, type ActionResult } from './_action';

const text = (max: number) => z.string().trim().max(max);
const archiveSchema = z.object({ id: z.uuid(), archived: z.boolean() });

/* ------------------------------------------------------------------------------- items */

export async function createItemAction(
  input: z.input<typeof createItemOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createItemOperation.schema, input, createItemOperation.run, {
    permission: 'settings:manage',
  });
}

export async function updateItemAction(
  input: z.input<typeof updateItemOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateItemOperation.schema, input, updateItemOperation.run, {
    permission: 'settings:manage',
  });
}

export async function setItemArchivedAction(
  input: z.input<typeof archiveSchema>,
): Promise<ActionResult<void>> {
  return runAction(archiveSchema, input, (data, ctx) => setItemArchived(ctx, data.id, data.archived), {
    permission: 'settings:manage',
  });
}

/* --------------------------------------------------------------------------- tax rates */

export async function createTaxRateAction(
  input: z.input<typeof createTaxRateOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createTaxRateOperation.schema, input, createTaxRateOperation.run, {
    permission: 'settings:manage',
  });
}

export async function updateTaxRateAction(
  input: z.input<typeof updateTaxRateOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateTaxRateOperation.schema, input, updateTaxRateOperation.run, {
    permission: 'settings:manage',
  });
}

export async function setTaxRateArchivedAction(
  input: z.input<typeof archiveSchema>,
): Promise<ActionResult<void>> {
  return runAction(archiveSchema, input, (data, ctx) => setTaxRateArchived(ctx, data.id, data.archived), {
    permission: 'settings:manage',
  });
}

/* ------------------------------------------------------------------------------- terms */

export async function createTermsAction(
  input: z.input<typeof createTermsOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createTermsOperation.schema, input, createTermsOperation.run, {
    permission: 'settings:manage',
  });
}

export async function updateTermsAction(
  input: z.input<typeof updateTermsOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateTermsOperation.schema, input, updateTermsOperation.run, {
    permission: 'settings:manage',
  });
}

export async function setDefaultTermsAction(input: { readonly id: string }): Promise<ActionResult<void>> {
  return runAction(z.object({ id: z.uuid() }), input, (data, ctx) => setDefaultTerms(ctx, data.id), {
    permission: 'settings:manage',
  });
}

export async function setTermsArchivedAction(
  input: z.input<typeof archiveSchema>,
): Promise<ActionResult<void>> {
  return runAction(archiveSchema, input, (data, ctx) => setTermsArchived(ctx, data.id, data.archived), {
    permission: 'settings:manage',
  });
}

/* ---------------------------------------------------------------------------- accounts */

export async function createAccountAction(
  input: z.input<typeof createAccountOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createAccountOperation.schema, input, createAccountOperation.run, {
    permission: 'settings:manage',
  });
}

export async function updateAccountAction(
  input: z.input<typeof updateAccountOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateAccountOperation.schema, input, updateAccountOperation.run, {
    permission: 'settings:manage',
  });
}

export async function setAccountArchivedAction(
  input: z.input<typeof archiveSchema>,
): Promise<ActionResult<void>> {
  return runAction(archiveSchema, input, (data, ctx) => setAccountArchived(ctx, data.id, data.archived), {
    permission: 'settings:manage',
  });
}

/* ---------------------------------------------------------------------------- mappings */

const mappingSchema = z.object({
  source: z.enum(MAPPING_SOURCES),
  key: text(80).min(1),
  itemId: z.uuid().nullable(),
});

export async function setMappingAction(input: z.input<typeof mappingSchema>): Promise<ActionResult<void>> {
  return runAction(mappingSchema, input, (data, ctx) => setMapping(ctx, data.source, data.key, data.itemId), {
    permission: 'settings:manage',
  });
}
