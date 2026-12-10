/** The log operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { saveIndirectEntry, savePaidHours, saveProductionBulk, saveProductionEntry } from '@/server/domain';
import {
  headcount,
  hours,
  indirectReason,
  isoDate,
  positiveCents,
  productionInput,
  text,
  uuid,
  version,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const bulkSchema = z.object({ entries: z.array(productionInput).min(1).max(5000) });
export const indirectSchema = z.object({
  id: uuid.nullable().optional(),
  siteId: uuid.nullable().optional(),
  workDate: isoDate,
  laborClassId: uuid.nullable().optional(),
  reason: indirectReason,
  headcount: headcount.nullable().optional(),
  hours,
  overtimeHours: hours.optional(),
  note: text(1000).nullable().optional(),
  version,
});
export const paidSchema = z.object({
  siteId: uuid.nullable().optional(),
  workDate: isoDate,
  laborClassId: uuid.nullable().optional(),
  paidHours: hours,
  paidCents: positiveCents.nullable().optional(),
  version,
});

export const saveProductionEntryOperation = operation(productionInput, (data, ctx) =>
  saveProductionEntry(ctx, data, { requireVersion: true }),
);

export const saveProductionBulkOperation = operation(bulkSchema, (data, ctx) =>
  saveProductionBulk(ctx, data.entries, { requireVersion: true }),
);

export const saveIndirectEntryOperation = operation(indirectSchema, (data, ctx) =>
  saveIndirectEntry(ctx, data),
);

export const savePaidHoursOperation = operation(paidSchema, (data, ctx) => savePaidHours(ctx, data));
