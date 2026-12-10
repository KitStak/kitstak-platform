/** The agency operations that both the screens and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createAgency, updateAgency } from '@/server/domain/agencies';
import { operation } from './_operation';

const text = (max: number) => z.string().trim().max(max).nullable().optional();
export const agencySchema = z.object({
  name: z.string().trim().min(1, 'Type a name.').max(120),
  email: text(254),
  phone: text(40),
  notes: text(2000),
});

export const createAgencyOperation = operation(agencySchema, (data, ctx) => createAgency(ctx, data));
export const updateAgencyOperation = operation(
  agencySchema.extend({ vendorId: z.string().uuid() }),
  (data, ctx) => updateAgency(ctx, data.vendorId, data),
);
