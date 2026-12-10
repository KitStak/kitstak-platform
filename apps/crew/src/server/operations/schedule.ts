/** The schedule operations that both the screens and the agent endpoint run (see `_operation.ts`). None of them sends anything to anyone. */
import 'server-only';
import { z } from 'zod';
import {
  addShiftsFromTemplates,
  assignPeopleToTemplate,
  assignPerson,
  copyLastWeek,
  createShift,
  updateShift,
} from '@/server/domain/schedule';
import { createTemplate, updateTemplate } from '@/server/domain/templates';
import { isRealDate } from '@/lib/dates';
import { operation } from './_operation';

const id = z.string().uuid();
export const scheduleDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01.')
  .refine(isRealDate, 'That date is not real.');
const date = scheduleDate;
const clock = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use a time like 06:00.');
const note = z.string().trim().max(500).nullable().optional();
const reason = z.string().trim().max(300).nullable().optional();
export const weekRef = z.object({ siteId: id, weekStart: date });

export const templateSchema = z.object({
  siteId: id,
  areaId: id.nullable().optional(),
  code: z.string().trim().min(1, 'Type a short code, like FIRST.').max(20),
  name: z.string().trim().min(1, 'Type a name.').max(80),
  startTime: clock,
  endTime: clock,
  unpaidBreakMinutes: z.number().int().min(0).max(240),
  paidBreakMinutes: z.number().int().min(0).max(240).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day.').max(7),
  defaultHeadcount: z.number().int().min(1).max(200),
  color: z.string().max(20).nullable().optional(),
  isDefault: z.boolean().optional(),
});
export const createTemplateOperation = operation(templateSchema, (data, ctx) => createTemplate(ctx, data));
export const updateTemplateOperation = operation(templateSchema.extend({ templateId: id }), (data, ctx) =>
  updateTemplate(ctx, data.templateId, data),
);

export const addFromTemplatesOperation = operation(
  weekRef.extend({
    templateIds: z.array(id).max(50).nullable().optional(),
    dates: z.array(date).max(7).nullable().optional(),
  }),
  (data, ctx) => addShiftsFromTemplates(ctx, data),
);
export const createShiftOperation = operation(
  z.object({
    siteId: id,
    workDate: date,
    templateId: id.nullable().optional(),
    startTime: clock.nullable().optional(),
    endTime: clock.nullable().optional(),
    unpaidBreakMinutes: z.number().int().min(0).max(240).nullable().optional(),
    headcount: z.number().int().min(1).max(200).nullable().optional(),
    areaId: id.nullable().optional(),
    note,
  }),
  (data, ctx) => createShift(ctx, data),
);
export const updateShiftOperation = operation(
  z.object({
    shiftId: id,
    version: z.number().int().min(1),
    startTime: clock.optional(),
    endTime: clock.optional(),
    unpaidBreakMinutes: z.number().int().min(0).max(240).optional(),
    headcount: z.number().int().min(1).max(200).optional(),
    areaId: id.nullable().optional(),
    leadPersonId: id.nullable().optional(),
    note,
  }),
  ({ shiftId, version, ...patch }, ctx) => updateShift(ctx, shiftId, version, patch),
);
export const assignPersonOperation = operation(
  z.object({ shiftId: id, personId: id, overrideReason: reason }),
  (data, ctx) => assignPerson(ctx, data),
);
export const assignCrewOperation = operation(
  weekRef.extend({
    templateId: id,
    personIds: z.array(id).min(1, 'Pick at least one person.').max(200),
    dates: z.array(date).max(7).nullable().optional(),
    overrideReason: reason,
  }),
  (data, ctx) => assignPeopleToTemplate(ctx, data),
);
export const copyLastWeekOperation = operation(weekRef, (data, ctx) => copyLastWeek(ctx, data));
