/** The labor plan (docs/crew/SPEC.md 4.9, 6.1 `/plan`, `/plan/paces`). Shared by the screens and the agent endpoint. */
import 'server-only';
import { z } from 'zod';
import {
  fillGap,
  removePace,
  removePlanInput,
  removeSignal,
  savePace,
  savePlanDay,
  savePlanInput,
  saveSignal,
  setIndirectPercent,
  setTempRate,
} from '@/server/domain/plan';
import { PLAN_ACTIVITIES } from '@/lib/plan';
import { operation } from './_operation';

const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().nullable().optional();
const amount = z.union([z.string().max(20), z.number()]);

export const savePlanInputOperation = operation(
  z.object({
    id: id.nullable().optional(),
    siteId: id,
    workDate: isoDate,
    label: z.string().max(120),
    activity: z.enum(PLAN_ACTIVITIES),
    unitLabel: z.string().max(30).nullable().optional(),
    units: amount,
    unitsPerLaborHour: amount.nullable().optional(),
    setupHours: amount.nullable().optional(),
    note: z.string().max(500).nullable().optional(),
    version,
  }),
  (data, ctx) => savePlanInput(ctx, data),
);
export const removePlanInputOperation = operation(z.object({ inputId: id }), (data, ctx) =>
  removePlanInput(ctx, data.inputId),
);
export const savePlanDayOperation = operation(
  z.object({
    siteId: id,
    workDate: isoDate,
    indirectHours: amount.nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  (data, ctx) => savePlanDay(ctx, data),
);
export const savePaceOperation = operation(
  z.object({
    id: id.nullable().optional(),
    siteId: id.nullable().optional(),
    activity: z.enum(PLAN_ACTIVITIES),
    unitLabel: z.string().max(30).nullable().optional(),
    unitsPerLaborHour: amount,
    effectiveFrom: isoDate,
    note: z.string().max(500).nullable().optional(),
    version,
  }),
  (data, ctx) => savePace(ctx, data),
);
export const removePaceOperation = operation(z.object({ paceId: id }), (data, ctx) =>
  removePace(ctx, data.paceId),
);
export const setIndirectPercentOperation = operation(z.object({ percent: amount }), (data, ctx) =>
  setIndirectPercent(ctx, data),
);
export const setTempRateOperation = operation(z.object({ classId: id, wage: amount }), (data, ctx) =>
  setTempRate(ctx, data),
);
export const saveSignalOperation = operation(
  z.object({
    id: id.nullable().optional(),
    title: z.string().max(160),
    startDate: isoDate,
    peoplePerDay: amount.nullable().optional(),
    siteId: id.nullable().optional(),
    note: z.string().max(500).nullable().optional(),
    version,
  }),
  (data, ctx) => saveSignal(ctx, data),
);
export const removeSignalOperation = operation(z.object({ signalId: id }), (data, ctx) =>
  removeSignal(ctx, data.signalId),
);
export const fillGapOperation = operation(
  z.object({
    siteId: id,
    workDate: isoDate,
    slots: z.number().int().min(1).max(200),
    templateId: id.nullable().optional(),
  }),
  (data, ctx) => fillGap(ctx, data),
);
