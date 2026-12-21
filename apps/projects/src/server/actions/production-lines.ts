'use server';
import { z } from 'zod';
import { retireLine, saveLine } from '@/server/domain/programs/lines';
import { autoPlan, carryForwardPlan, savePlan } from '@/server/domain/programs/plan';
import { runAction } from './_action';
import { isoDate, programKey, uuid } from './program-schemas';

const minutes = z.number().int('Use whole minutes.').min(0).max(1440, 'Use 1,440 minutes or fewer.');

const lineSchema = z
  .object({
    name: z.string().trim().min(1, 'Give the line a name.').max(80, 'Use 80 characters or fewer.'),
    workingDays: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day.').max(7).nullable(),
    daysOff: z.array(isoDate).max(366),
    downRanges: z
      .array(z.object({ from: isoDate, to: isoDate, reason: z.string().max(120).nullable() }).strict())
      .max(100),
    ratePerHour: z.number().positive('Use a number above 0.').lt(10_000_000).nullable(),
    hoursPerDay: z.number().positive('Use a number above 0.').max(24, 'Use 24 hours or fewer.'),
    downtimeMinutes: minutes,
    changeoverMinutes: minutes,
    variantIds: z.array(uuid).max(500),
  })
  .strict();

const saveSchema = z.object({
  key: programKey,
  target: z.object({ id: uuid, version: z.number().int().min(1) }).optional(),
  line: lineSchema,
});

export async function saveLineAction(input: z.input<typeof saveSchema>) {
  return runAction(saveSchema, input, (data, ctx) => saveLine(ctx, data.key, data.line, data.target), {
    permission: 'core.org.read',
    revalidate: false,
    name: 'saveLine',
  });
}

const retireSchema = z.object({ key: programKey, id: uuid, version: z.number().int().min(1) });

export async function retireLineAction(input: z.input<typeof retireSchema>) {
  return runAction(retireSchema, input, (data, ctx) => retireLine(ctx, data.key, data.id, data.version), {
    permission: 'core.org.read',
    revalidate: false,
    name: 'retireLine',
  });
}

const planDay = z.object({ day: isoDate, qty: z.number().min(0).lt(100_000_000) }).strict();

const savePlanSchema = z.object({
  key: programKey,
  note: z.string().max(200).nullable().optional(),
  source: z.enum(['manual', 'split', 'move']).optional(),
  changes: z
    .array(z.object({ buildId: uuid, days: z.array(planDay).max(366) }).strict())
    .min(1)
    .max(200),
});

export async function savePlanAction(input: z.input<typeof savePlanSchema>) {
  return runAction(
    savePlanSchema,
    input,
    (data, ctx) => savePlan(ctx, data.key, data.changes, { source: data.source, note: data.note }),
    { permission: 'core.org.read', revalidate: false, name: 'savePlan' },
  );
}

const autoPlanSchema = z.object({
  key: programKey,
  buildIds: z.array(uuid).min(1).max(200),
  from: isoDate.optional(),
  mode: z.enum(['fill', 'even']).optional(),
  days: z.number().int().min(1).max(366).optional(),
});

export async function autoPlanAction(input: z.input<typeof autoPlanSchema>) {
  return runAction(
    autoPlanSchema,
    input,
    (data, ctx) =>
      autoPlan(ctx, data.key, data.buildIds, { from: data.from, mode: data.mode, days: data.days }),
    { permission: 'core.org.read', revalidate: false, name: 'autoPlan' },
  );
}

const carrySchema = z.object({ key: programKey, buildIds: z.array(uuid).min(1).max(500).optional() });

export async function carryForwardAction(input: z.input<typeof carrySchema>) {
  return runAction(carrySchema, input, (data, ctx) => carryForwardPlan(ctx, data.key, data.buildIds), {
    permission: 'core.org.read',
    revalidate: false,
    name: 'carryForwardPlan',
  });
}
