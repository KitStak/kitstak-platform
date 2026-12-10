/** The schedules operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createSchedule,
  endSchedule,
  pauseSchedule,
  resumeSchedule,
  updateSchedule,
} from '@/server/domain/programs';
import { isoDate, programKey, scheduleInputSchema, uuid, version } from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const createSchema = z.object({ key: programKey, input: scheduleInputSchema });
/**
 * Only what the patch names changes. `partial()` alone keeps the create defaults, and Zod fills them
 * in for a field that is left out: a rename would reset the days, the skipped dates and the lead time.
 */
const { days, intervalWeeks, leadDays, skipHolidays, skipDates } = scheduleInputSchema.shape;
export const schedulePatchSchema = scheduleInputSchema
  .extend({
    days: days.removeDefault(),
    intervalWeeks: intervalWeeks.removeDefault(),
    leadDays: leadDays.removeDefault(),
    skipHolidays: skipHolidays.removeDefault(),
    skipDates: skipDates.removeDefault(),
  })
  .partial();
export const updateSchema = z.object({
  id: uuid,
  expectedVersion: version,
  patch: schedulePatchSchema,
  regenerateFuture: z.boolean().optional(),
});
export const idOnly = z.object({ id: uuid });
export const endSchema = z.object({ id: uuid, endsOn: isoDate });

export const createScheduleOperation = operation(createSchema, (data, ctx) =>
  createSchedule(ctx, data.key, data.input),
);

export const updateScheduleOperation = operation(updateSchema, (data, ctx) =>
  updateSchedule(ctx, data.id, data.patch, data.expectedVersion, { regenerateFuture: data.regenerateFuture }),
);

export const pauseScheduleOperation = operation(idOnly, (data, ctx) => pauseSchedule(ctx, data.id));

export const resumeScheduleOperation = operation(idOnly, (data, ctx) => resumeSchedule(ctx, data.id));

export const endScheduleOperation = operation(endSchema, (data, ctx) =>
  endSchedule(ctx, data.id, { endsOn: data.endsOn }),
);
