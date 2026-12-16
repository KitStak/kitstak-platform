'use server';
import { z } from 'zod';
import {
  deleteClient,
  deleteItem,
  deleteJobType,
  deleteVasService,
  restoreClient,
  restoreVasService,
} from '@/server/domain';
import {
  createClientSchema,
  updateClientSchema,
  createJobTypeSchema,
  updateJobTypeSchema,
  createItemSchema,
  updateItemSchema,
  createServiceSchema,
  updateServiceSchema,
  createClientOperation,
  updateClientOperation,
  createJobTypeOperation,
  updateJobTypeOperation,
  createItemOperation,
  updateItemOperation,
  createVasServiceOperation,
  updateVasServiceOperation,
} from '@/server/operations/catalog';
import { runAction } from './_action';
import { uuid } from './schemas';

export type CreateClientActionInput = z.input<typeof createClientSchema>;
export async function createClientAction(input: CreateClientActionInput) {
  return runAction(createClientOperation.schema, input, createClientOperation.run, {
    permission: 'job:manage',
  });
}

/** A new name close to another client's is refused with `fields.clientLookAlike` until `confirmNew` is true, like `createClientAction`. */
export async function updateClientAction(input: z.input<typeof updateClientSchema>) {
  return runAction(updateClientOperation.schema, input, updateClientOperation.run, {
    permission: 'job:manage',
  });
}

const clientIdSchema = z.object({ clientId: uuid });
export async function deleteClientAction(input: z.input<typeof clientIdSchema>) {
  return runAction(clientIdSchema, input, (data, ctx) => deleteClient(ctx, data.clientId), {
    permission: 'job:manage',
  });
}
export async function restoreClientAction(input: z.input<typeof clientIdSchema>) {
  return runAction(clientIdSchema, input, (data, ctx) => restoreClient(ctx, data.clientId), {
    permission: 'job:manage',
  });
}

export async function createJobTypeAction(input: z.input<typeof createJobTypeSchema>) {
  return runAction(createJobTypeOperation.schema, input, createJobTypeOperation.run, {
    permission: 'job:manage',
  });
}

export async function updateJobTypeAction(input: z.input<typeof updateJobTypeSchema>) {
  return runAction(updateJobTypeOperation.schema, input, updateJobTypeOperation.run, {
    permission: 'job:manage',
  });
}

const jobTypeIdSchema = z.object({ jobTypeId: uuid });
export async function deleteJobTypeAction(input: z.input<typeof jobTypeIdSchema>) {
  return runAction(jobTypeIdSchema, input, (data, ctx) => deleteJobType(ctx, data.jobTypeId), {
    permission: 'job:manage',
  });
}

export async function createItemAction(input: z.input<typeof createItemSchema>) {
  return runAction(createItemOperation.schema, input, createItemOperation.run, { permission: 'cost:manage' });
}

export async function updateItemAction(input: z.input<typeof updateItemSchema>) {
  return runAction(updateItemOperation.schema, input, updateItemOperation.run, { permission: 'cost:manage' });
}

const itemIdSchema = z.object({ itemId: uuid });
export async function deleteItemAction(input: z.input<typeof itemIdSchema>) {
  return runAction(itemIdSchema, input, (data, ctx) => deleteItem(ctx, data.itemId), {
    permission: 'cost:manage',
  });
}

export async function createVasServiceAction(input: z.input<typeof createServiceSchema>) {
  return runAction(createVasServiceOperation.schema, input, createVasServiceOperation.run, {
    permission: 'vas:manage',
  });
}

export async function updateVasServiceAction(input: z.input<typeof updateServiceSchema>) {
  return runAction(updateVasServiceOperation.schema, input, updateVasServiceOperation.run, {
    permission: 'vas:manage',
  });
}

const serviceIdSchema = z.object({ serviceId: uuid });
export async function deleteVasServiceAction(input: z.input<typeof serviceIdSchema>) {
  return runAction(serviceIdSchema, input, (data, ctx) => deleteVasService(ctx, data.serviceId), {
    permission: 'vas:manage',
  });
}

/** Undo of a deleted extra service. */
export async function restoreVasServiceAction(input: z.input<typeof serviceIdSchema>) {
  return runAction(serviceIdSchema, input, (data, ctx) => restoreVasService(ctx, data.serviceId), {
    permission: 'vas:manage',
  });
}
