'use server';
/** Customer and vendor actions (SPEC 5.1, 5.2). The domain checks the Ledger right of each. */
import { z } from 'zod';
import { archiveVendor, restoreVendor } from '@/server/domain/vendors';
import { addCustomerFromCrm } from '@/server/domain/crm-accounts';
import {
  createCustomerOperation,
  createVendorOperation,
  updateCustomerOperation,
  updateVendorOperation,
} from '@/server/operations/parties';
import { runAction, type ActionResult } from './_action';

export async function createCustomerAction(
  input: z.input<typeof createCustomerOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createCustomerOperation.schema, input, createCustomerOperation.run, {
    permission: 'invoice:write',
  });
}

export async function updateCustomerAction(
  input: z.input<typeof updateCustomerOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateCustomerOperation.schema, input, updateCustomerOperation.run, {
    permission: 'invoice:write',
  });
}

export async function createVendorAction(
  input: z.input<typeof createVendorOperation.schema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(createVendorOperation.schema, input, createVendorOperation.run, {
    permission: 'bill:enter',
  });
}

export async function updateVendorAction(
  input: z.input<typeof updateVendorOperation.schema>,
): Promise<ActionResult<void>> {
  return runAction(updateVendorOperation.schema, input, updateVendorOperation.run, {
    permission: 'bill:enter',
  });
}

const archiveSchema = z.object({ id: z.uuid(), archived: z.boolean(), confirmCrew: z.boolean().optional() });

export async function setVendorArchivedAction(
  input: z.input<typeof archiveSchema>,
): Promise<ActionResult<void>> {
  return runAction(
    archiveSchema,
    input,
    (data, ctx) =>
      data.archived
        ? archiveVendor(ctx, data.id, { confirmCrew: data.confirmCrew })
        : restoreVendor(ctx, data.id),
    { permission: 'bill:enter' },
  );
}

const fromCrmSchema = z.object({ itemId: z.uuid(), code: z.string().trim().max(40).nullable().optional() });

/** "Add from CRM" (SPEC 9.6): one CRM account becomes a customer, linked both ways. */
export async function addCustomerFromCrmAction(
  input: z.input<typeof fromCrmSchema>,
): Promise<ActionResult<{ id: string }>> {
  return runAction(
    fromCrmSchema,
    input,
    async (data, ctx) => ({
      id: await addCustomerFromCrm(ctx, data.itemId, data.code ?? null),
    }),
    { permission: 'invoice:write' },
  );
}
