/** The time operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { addManualTime } from '@/server/domain';
import { isoDate, uuid } from '@/server/actions/schemas';
import { operation } from './_operation';

export const manualSchema = z.object({
  taskId: uuid,
  minutes: z.number().int().min(1, 'Enter at least 1 minute.').max(1440, 'Enter up to 24 hours.'),
  date: isoDate.optional(),
  note: z.string().max(500).nullable().optional(),
  billable: z.boolean().optional(),
});

export const addManualTimeOperation = operation(manualSchema, (data, ctx) => addManualTime(ctx, data));
