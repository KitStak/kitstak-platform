'use server';
/**
 * Schedule actions (docs/crew/SPEC.md 6.1 `/schedule`, `/schedule/templates`, `/schedule/requests`,
 * `/me`). The domain checks every right; these only validate the shape. A publish queues email and
 * sends it after the answer (`after`), so the supervisor never waits on the mail provider.
 */
import { after } from 'next/server';
import { z } from 'zod';
import { deliverScheduleEmail, markNoticesRead } from '@/server/domain/notices';
import { swapOptions } from '@/server/domain/my-work';
import { publishPreview, publishWeek } from '@/server/domain/publish';
import { addShiftsFromTemplates, assignPeopleToTemplate, assignPerson, clearDraft, copyLastWeek, createShift, removeShift, unassignPerson, updateShift } from '@/server/domain/schedule';
import { answerSwap, cancelRequest, decideShiftRequest, requestDrop, requestPickup, requestSwap } from '@/server/domain/shift-requests';
import { archiveTemplate, createTemplate, updateTemplate } from '@/server/domain/templates';
import { runAction } from './_action';

const id = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01.');
const clock = z.string().regex(/^\d{1,2}:\d{2}(:\d{2})?$/, 'Use a time like 06:00.');
const note = z.string().trim().max(500).nullable().optional();
const weekRef = z.object({ siteId: id, weekStart: date });

/* Templates */

const templateSchema = z.object({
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
export async function createTemplateAction(input: z.input<typeof templateSchema>) {
  return runAction(templateSchema, input, (data, ctx) => createTemplate(ctx, data));
}
const updateTemplateSchema = templateSchema.extend({ templateId: id });
export async function updateTemplateAction(input: z.input<typeof updateTemplateSchema>) {
  return runAction(updateTemplateSchema, input, (data, ctx) => updateTemplate(ctx, data.templateId, data));
}
const templateIdSchema = z.object({ templateId: id });
export async function archiveTemplateAction(input: z.input<typeof templateIdSchema>) {
  return runAction(templateIdSchema, input, (data, ctx) => archiveTemplate(ctx, data.templateId));
}

/* Shifts */

const fromTemplatesSchema = weekRef.extend({ templateIds: z.array(id).max(50).nullable().optional(), dates: z.array(date).max(7).nullable().optional() });
export async function addShiftsFromTemplatesAction(input: z.input<typeof fromTemplatesSchema>) {
  return runAction(fromTemplatesSchema, input, (data, ctx) => addShiftsFromTemplates(ctx, data));
}
const shiftSchema = z.object({
  siteId: id,
  workDate: date,
  templateId: id.nullable().optional(),
  startTime: clock.nullable().optional(),
  endTime: clock.nullable().optional(),
  unpaidBreakMinutes: z.number().int().min(0).max(240).nullable().optional(),
  headcount: z.number().int().min(1).max(200).nullable().optional(),
  areaId: id.nullable().optional(),
  note,
});
export async function createShiftAction(input: z.input<typeof shiftSchema>) {
  return runAction(shiftSchema, input, (data, ctx) => createShift(ctx, data));
}
const updateShiftSchema = z.object({
  shiftId: id,
  version: z.number().int().min(1),
  startTime: clock.optional(),
  endTime: clock.optional(),
  unpaidBreakMinutes: z.number().int().min(0).max(240).optional(),
  headcount: z.number().int().min(1).max(200).optional(),
  areaId: id.nullable().optional(),
  leadPersonId: id.nullable().optional(),
  note,
});
export async function updateShiftAction(input: z.input<typeof updateShiftSchema>) {
  return runAction(updateShiftSchema, input, ({ shiftId, version, ...patch }, ctx) => updateShift(ctx, shiftId, version, patch));
}
const shiftIdSchema = z.object({ shiftId: id });
export async function removeShiftAction(input: z.input<typeof shiftIdSchema>) {
  return runAction(shiftIdSchema, input, (data, ctx) => removeShift(ctx, data.shiftId));
}

/* People on shifts */

const assignSchema = z.object({ shiftId: id, personId: id, overrideReason: z.string().trim().max(300).nullable().optional() });
export async function assignPersonAction(input: z.input<typeof assignSchema>) {
  return runAction(assignSchema, input, (data, ctx) => assignPerson(ctx, data));
}
const assignmentIdSchema = z.object({ assignmentId: id });
export async function unassignPersonAction(input: z.input<typeof assignmentIdSchema>) {
  return runAction(assignmentIdSchema, input, (data, ctx) => unassignPerson(ctx, data.assignmentId));
}
const crewSchema = weekRef.extend({ templateId: id, personIds: z.array(id).min(1, 'Pick at least one person.').max(200), dates: z.array(date).max(7).nullable().optional(), overrideReason: z.string().trim().max(300).nullable().optional() });
export async function assignCrewAction(input: z.input<typeof crewSchema>) {
  return runAction(crewSchema, input, (data, ctx) => assignPeopleToTemplate(ctx, data));
}

/* Whole weeks */

export async function copyLastWeekAction(input: z.input<typeof weekRef>) {
  return runAction(weekRef, input, (data, ctx) => copyLastWeek(ctx, data));
}
export async function clearDraftAction(input: z.input<typeof weekRef>) {
  return runAction(weekRef, input, (data, ctx) => clearDraft(ctx, data));
}
export async function publishPreviewAction(input: z.input<typeof weekRef>) {
  return runAction(weekRef, input, (data, ctx) => publishPreview(ctx, data), { read: true, revalidate: false });
}
const publishSchema = weekRef.extend({ version: z.number().int().min(0).nullable().optional() });
export async function publishWeekAction(input: z.input<typeof publishSchema>) {
  return runAction(publishSchema, input, async (data, ctx) => {
    const result = await publishWeek(ctx, { ...data, version: data.version || null });
    if (result.emails > 0) after(() => deliverScheduleEmail(ctx.orgId).then(() => undefined));
    return result;
  });
}

/* Requests */

const askSchema = z.object({ shiftId: id, note });
export async function requestPickupAction(input: z.input<typeof askSchema>) {
  return runAction(askSchema, input, (data, ctx) => requestPickup(ctx, data));
}
export async function requestDropAction(input: z.input<typeof askSchema>) {
  return runAction(askSchema, input, (data, ctx) => requestDrop(ctx, data));
}
const swapSchema = z.object({ shiftId: id, toShiftId: id, toPersonId: id, note });
export async function requestSwapAction(input: z.input<typeof swapSchema>) {
  return runAction(swapSchema, input, (data, ctx) => requestSwap(ctx, data));
}
export async function swapOptionsAction(input: z.input<typeof shiftIdSchema>) {
  return runAction(shiftIdSchema, input, (data, ctx) => swapOptions(ctx, data.shiftId), { read: true, revalidate: false });
}
const requestIdSchema = z.object({ requestId: id });
export async function cancelRequestAction(input: z.input<typeof requestIdSchema>) {
  return runAction(requestIdSchema, input, (data, ctx) => cancelRequest(ctx, data.requestId));
}
const answerSchema = z.object({ requestId: id, agree: z.boolean() });
export async function answerSwapAction(input: z.input<typeof answerSchema>) {
  return runAction(answerSchema, input, (data, ctx) => answerSwap(ctx, data));
}
const decideSchema = z.object({ requestId: id, approve: z.boolean(), note });
export async function decideRequestAction(input: z.input<typeof decideSchema>) {
  return runAction(decideSchema, input, (data, ctx) => decideShiftRequest(ctx, data));
}

/* Notices */

const readSchema = z.object({ ids: z.array(id).max(100).optional() });
export async function markNoticesReadAction(input: z.input<typeof readSchema>) {
  return runAction(readSchema, input, (data, ctx) => markNoticesRead(ctx, data.ids), { read: true });
}
