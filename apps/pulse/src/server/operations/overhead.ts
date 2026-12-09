/** Repeating company cost operations, shared by the server actions and the agent endpoint (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { COMPANY_COST_CATEGORIES } from '@/lib/constants';
import { saveRecurringCost, setRecurringCostActive } from '@/server/domain';
import { cents, isoDate, text, uuid, version } from '@/server/actions/schemas';
import { operation } from './_operation';

export const recurringCostSchema = z.object({
  id: uuid.nullable().optional(),
  category: z.enum(COMPANY_COST_CATEGORIES),
  amountCents: cents.min(1, 'Enter an amount above zero.'),
  vendor: text(200).nullable().optional(),
  note: text(1000).nullable().optional(),
  dayOfMonth: z
    .number()
    .int()
    .min(1, 'Pick a day from 1 to 28.')
    .max(28, 'Pick a day from 1 to 28, or the last day of the month.')
    .nullable()
    .optional(),
  startsOn: isoDate,
  endsOn: isoDate.nullable().optional(),
  siteId: uuid.nullable().optional(),
  version,
});

export const recurringCostActiveSchema = z.object({ id: uuid, active: z.boolean(), version });

export const saveRecurringCostOperation = operation(recurringCostSchema, (data, ctx) =>
  saveRecurringCost(ctx, data),
);

export const setRecurringCostActiveOperation = operation(recurringCostActiveSchema, (data, ctx) =>
  setRecurringCostActive(ctx, data),
);
