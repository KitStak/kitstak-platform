import { z } from 'zod';
import { envelope, units } from './workflow-fields';
export const timeEntryApproved = z
  .strictObject({
    ...envelope('time_entry', 'approved', 'crew'),
    payload: z.strictObject({
      siteId: z.uuid(),
      weekStart: z.iso.date(),
      entries: z.array(
        z.strictObject({
          personId: z.uuid(),
          workDate: z.iso.date(),
          laborClassId: z.uuid().nullable(),
          jobId: z.uuid().nullable(),
          regular: units,
          overtime: units,
          doubleTime: units,
        }),
      ),
    }),
  })
  .refine(
    (v) =>
      v.entityId === v.payload.siteId + ':' + v.payload.weekStart &&
      v.payload.entries.every((e) => {
        const days = (Date.parse(e.workDate) - Date.parse(v.payload.weekStart)) / 86400000;
        return days >= 0 && days < 7;
      }),
  );
export type TimeEntryApproved = z.infer<typeof timeEntryApproved>;
