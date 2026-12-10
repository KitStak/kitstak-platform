/** The entries operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { saveCost, saveMaterialUsage, saveRevenue, saveVasEntry } from '@/server/domain';
import {
  cents,
  costCategory,
  headcount,
  hours,
  isoDate,
  partsOwner,
  positiveCents,
  quantity,
  revenueKind,
  text,
  unitPrice,
  uuid,
  version,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const usageSchema = z.object({
  id: uuid.nullable().optional(),
  jobId: uuid,
  usageDate: isoDate,
  itemId: uuid.nullable().optional(),
  itemSku: text(80).nullable().optional(),
  itemName: text(200).nullable().optional(),
  quantityUsed: quantity,
  quantityScrapped: quantity.optional(),
  quantityPlanned: quantity.nullable().optional(),
  unitCost: unitPrice.nullable().optional(),
  uom: text(20).nullable().optional(),
  lot: text(80).nullable().optional(),
  suppliedBy: partsOwner.nullable().optional(),
  note: text(1000).nullable().optional(),
  version,
});
export const costSchema = z.object({
  id: uuid.nullable().optional(),
  jobId: uuid.nullable().optional(),
  clientId: uuid.nullable().optional(),
  siteId: uuid.nullable().optional(),
  costDate: isoDate,
  category: costCategory,
  amountCents: cents,
  vendor: text(200).nullable().optional(),
  reference: text(120).nullable().optional(),
  note: text(1000).nullable().optional(),
  version,
});
export const revenueSchema = z
  .object({
    id: uuid.nullable().optional(),
    jobId: uuid.nullable().optional(),
    clientId: uuid.nullable().optional(),
    revenueDate: isoDate,
    kind: revenueKind,
    description: text(500).nullable().optional(),
    quantity: quantity.nullable().optional(),
    unitPrice: unitPrice.nullable().optional(),
    amountCents: cents.nullable().optional(),
    invoiceNumber: text(80).nullable().optional(),
    vasServiceId: uuid.nullable().optional(),
    serviceLabel: text(120).nullable().optional(),
    approved: z.boolean().optional(),
    note: text(1000).nullable().optional(),
    version,
  })
  .refine((data) => Boolean(data.jobId) || Boolean(data.clientId), {
    message: 'Pick a job or a client.',
    path: ['jobId'],
  });
export const vasSchema = z
  .object({
    id: uuid.nullable().optional(),
    vasServiceId: uuid,
    jobId: uuid.nullable().optional(),
    clientId: uuid.nullable().optional(),
    siteId: uuid.nullable().optional(),
    workDate: isoDate,
    quantity,
    unitPrice: unitPrice.nullable().optional(),
    amountCents: cents.nullable().optional(),
    laborClassId: uuid.nullable().optional(),
    headcount: headcount.nullable().optional(),
    hours: hours.optional(),
    overtimeHours: hours.optional(),
    materialCents: positiveCents.nullable().optional(),
    note: text(1000).nullable().optional(),
    version,
  })
  .refine((data) => Boolean(data.jobId) || Boolean(data.clientId), {
    message: 'Pick a job or a client.',
    path: ['jobId'],
  });

export const saveMaterialUsageOperation = operation(usageSchema, (data, ctx) => saveMaterialUsage(ctx, data));

export const saveCostOperation = operation(costSchema, (data, ctx) => saveCost(ctx, data));

export const saveRevenueOperation = operation(revenueSchema, (data, ctx) => saveRevenue(ctx, data));

export const saveVasEntryOperation = operation(vasSchema, (data, ctx) => saveVasEntry(ctx, data));
