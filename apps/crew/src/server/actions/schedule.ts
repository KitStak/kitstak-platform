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
import { clearDraft, removeShift, unassignPerson } from '@/server/domain/schedule';
import {
  answerSwap,
  cancelRequest,
  decideShiftRequest,
  requestDrop,
  requestPickup,
  requestSwap,
} from '@/server/domain/shift-requests';
import { archiveTemplate } from '@/server/domain/templates';
import { fillOpenSpots } from '@/server/domain/schedule-fill';
import { setAvailability } from '@/server/domain/availability';
import {
  addFromTemplatesOperation,
  assignCrewOperation,
  assignPersonOperation,
  copyLastWeekOperation,
  createShiftOperation,
  createTemplateOperation,
  updateShiftOperation,
  updateTemplateOperation,
  weekRef,
} from '@/server/operations/schedule';
import { runAction } from './_action';

const id = z.string().uuid();
const note = z.string().trim().max(500).nullable().optional();

/* Templates */

export async function createTemplateAction(input: z.input<typeof createTemplateOperation.schema>) {
  return runAction(createTemplateOperation.schema, input, createTemplateOperation.run, {
    permission: 'schedule:draft',
  });
}
export async function updateTemplateAction(input: z.input<typeof updateTemplateOperation.schema>) {
  return runAction(updateTemplateOperation.schema, input, updateTemplateOperation.run, {
    permission: 'schedule:draft',
  });
}
const templateIdSchema = z.object({ templateId: id });
export async function archiveTemplateAction(input: z.input<typeof templateIdSchema>) {
  return runAction(templateIdSchema, input, (data, ctx) => archiveTemplate(ctx, data.templateId), {
    permission: 'schedule:draft',
  });
}

/* Shifts */

export async function addShiftsFromTemplatesAction(input: z.input<typeof addFromTemplatesOperation.schema>) {
  return runAction(addFromTemplatesOperation.schema, input, addFromTemplatesOperation.run, {
    permission: 'schedule:draft',
  });
}
export async function createShiftAction(input: z.input<typeof createShiftOperation.schema>) {
  return runAction(createShiftOperation.schema, input, createShiftOperation.run, {
    permission: 'schedule:draft',
  });
}
export async function updateShiftAction(input: z.input<typeof updateShiftOperation.schema>) {
  return runAction(updateShiftOperation.schema, input, updateShiftOperation.run, {
    permission: 'schedule:draft',
  });
}
const shiftIdSchema = z.object({ shiftId: id });
export async function removeShiftAction(input: z.input<typeof shiftIdSchema>) {
  return runAction(shiftIdSchema, input, (data, ctx) => removeShift(ctx, data.shiftId), {
    permission: 'schedule:draft',
  });
}

/* People on shifts */

export async function assignPersonAction(input: z.input<typeof assignPersonOperation.schema>) {
  return runAction(assignPersonOperation.schema, input, assignPersonOperation.run, {
    permission: 'schedule:draft',
  });
}
const assignmentIdSchema = z.object({ assignmentId: id });
export async function unassignPersonAction(input: z.input<typeof assignmentIdSchema>) {
  return runAction(assignmentIdSchema, input, (data, ctx) => unassignPerson(ctx, data.assignmentId), {
    permission: 'schedule:draft',
  });
}
export async function assignCrewAction(input: z.input<typeof assignCrewOperation.schema>) {
  return runAction(assignCrewOperation.schema, input, assignCrewOperation.run, {
    permission: 'schedule:draft',
  });
}

/* Whole weeks */

export async function copyLastWeekAction(input: z.input<typeof copyLastWeekOperation.schema>) {
  return runAction(copyLastWeekOperation.schema, input, copyLastWeekOperation.run, {
    permission: 'schedule:draft',
  });
}
const fillSchema = weekRef.extend({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});
/** One click fill of open spots (the toolbar for the week, the plan gap dialog for one day). */
export async function fillOpenSpotsAction(input: z.input<typeof fillSchema>) {
  return runAction(fillSchema, input, (data, ctx) => fillOpenSpots(ctx, data), {
    permission: 'schedule:draft',
  });
}

const minute = z.number().int().min(0).max(1440).nullable();
const availabilitySchema = z.object({
  personId: id,
  days: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        available: z.boolean(),
        fromMinute: minute,
        toMinute: minute,
      }),
    )
    .max(7),
  until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});
/** When a person can work: a worker for themselves on /me, a supervisor on the person page. */
export async function setAvailabilityAction(input: z.input<typeof availabilitySchema>) {
  return runAction(
    availabilitySchema,
    input,
    (data, ctx) => setAvailability(ctx, data.personId, { days: data.days, until: data.until ?? null }),
    { permission: ['person:manage', 'schedule:draft', 'self:request'] },
  );
}

export async function clearDraftAction(input: z.input<typeof weekRef>) {
  return runAction(weekRef, input, (data, ctx) => clearDraft(ctx, data), { permission: 'schedule:draft' });
}
export async function publishPreviewAction(input: z.input<typeof weekRef>) {
  return runAction(weekRef, input, (data, ctx) => publishPreview(ctx, data), {
    permission: 'schedule:publish',
    read: true,
    revalidate: false,
  });
}
const publishSchema = weekRef.extend({ version: z.number().int().min(0).nullable().optional() });
export async function publishWeekAction(input: z.input<typeof publishSchema>) {
  return runAction(
    publishSchema,
    input,
    async (data, ctx) => {
      const result = await publishWeek(ctx, { ...data, version: data.version || null });
      if (result.emails > 0) after(() => deliverScheduleEmail(ctx.orgId).then(() => undefined));
      return result;
    },
    { permission: 'schedule:publish' },
  );
}

/* Requests */

const askSchema = z.object({ shiftId: id, note });
export async function requestPickupAction(input: z.input<typeof askSchema>) {
  return runAction(askSchema, input, (data, ctx) => requestPickup(ctx, data), { permission: 'self:request' });
}
export async function requestDropAction(input: z.input<typeof askSchema>) {
  return runAction(askSchema, input, (data, ctx) => requestDrop(ctx, data), { permission: 'self:request' });
}
const swapSchema = z.object({ shiftId: id, toShiftId: id, toPersonId: id, note });
export async function requestSwapAction(input: z.input<typeof swapSchema>) {
  return runAction(swapSchema, input, (data, ctx) => requestSwap(ctx, data), { permission: 'self:request' });
}
export async function swapOptionsAction(input: z.input<typeof shiftIdSchema>) {
  return runAction(shiftIdSchema, input, (data, ctx) => swapOptions(ctx, data.shiftId), {
    permission: 'self:read',
    read: true,
    revalidate: false,
  });
}
const requestIdSchema = z.object({ requestId: id });
export async function cancelRequestAction(input: z.input<typeof requestIdSchema>) {
  return runAction(requestIdSchema, input, (data, ctx) => cancelRequest(ctx, data.requestId), {
    permission: 'self:request',
  });
}
const answerSchema = z.object({ requestId: id, agree: z.boolean() });
export async function answerSwapAction(input: z.input<typeof answerSchema>) {
  return runAction(answerSchema, input, (data, ctx) => answerSwap(ctx, data), { permission: 'self:request' });
}
const decideSchema = z.object({ requestId: id, approve: z.boolean(), note });
export async function decideRequestAction(input: z.input<typeof decideSchema>) {
  return runAction(decideSchema, input, (data, ctx) => decideShiftRequest(ctx, data), {
    permission: 'request:decide',
  });
}

/* Notices */

const readSchema = z.object({ ids: z.array(id).max(100).optional() });
export async function markNoticesReadAction(input: z.input<typeof readSchema>) {
  return runAction(readSchema, input, (data, ctx) => markNoticesRead(ctx, data.ids), {
    permission: 'membership',
    read: true,
  });
}
