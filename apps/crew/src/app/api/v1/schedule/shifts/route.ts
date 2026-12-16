/**
 * PUT /api/v1/schedule/shifts (SPEC 8.8): autosave of one shift with the `version` the editor read.
 * A stale version answers 409 CONFLICT; the client reloads the week and shows the new row.
 */
import { z } from 'zod';
import { updateShift } from '@/server/domain/schedule';
import { DomainError } from '@/server/errors';
import { apiRoute, readJson } from '@/server/http/api';

export const dynamic = 'force-dynamic';

const clock = z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/);
const body = z.object({
  shiftId: z.string().uuid(),
  version: z.number().int().min(1),
  startTime: clock.optional(),
  endTime: clock.optional(),
  unpaidBreakMinutes: z.number().int().min(0).max(240).optional(),
  headcount: z.number().int().min(1).max(200).optional(),
  areaId: z.string().uuid().nullable().optional(),
  leadPersonId: z.string().uuid().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export const PUT = apiRoute(
  async ({ ctx, request }) => {
    const parsed = body.safeParse(await readJson(request));
    if (!parsed.success) throw new DomainError('VALIDATION', 'Some fields need another look.');
    const { shiftId, version, ...patch } = parsed.data;
    return updateShift(ctx, shiftId, version, patch);
  },
  { permission: 'schedule:draft' },
);
