'use server';
/** The labor plan (docs/crew/SPEC.md 6.1 `/plan`, `/plan/paces`, and Fill the gap on `/schedule`). */
import { z } from 'zod';
import { readIndirectFromPulse } from '@/server/domain/plan';
import {
  fillGapOperation,
  removePaceOperation,
  removePlanInputOperation,
  removeSignalOperation,
  savePaceOperation,
  savePlanDayOperation,
  savePlanInputOperation,
  saveSignalOperation,
  setIndirectPercentOperation,
  setTempRateOperation,
} from '@/server/operations/plan';
import { runAction } from './_action';

export async function savePlanInputAction(input: z.input<typeof savePlanInputOperation.schema>) {
  return runAction(savePlanInputOperation.schema, input, savePlanInputOperation.run, {
    permission: 'plan:manage',
  });
}
export async function removePlanInputAction(input: z.input<typeof removePlanInputOperation.schema>) {
  return runAction(removePlanInputOperation.schema, input, removePlanInputOperation.run, {
    permission: 'plan:manage',
  });
}
export async function savePlanDayAction(input: z.input<typeof savePlanDayOperation.schema>) {
  return runAction(savePlanDayOperation.schema, input, savePlanDayOperation.run, {
    permission: 'plan:manage',
  });
}
export async function savePaceAction(input: z.input<typeof savePaceOperation.schema>) {
  return runAction(savePaceOperation.schema, input, savePaceOperation.run, { permission: 'plan:manage' });
}
export async function removePaceAction(input: z.input<typeof removePaceOperation.schema>) {
  return runAction(removePaceOperation.schema, input, removePaceOperation.run, { permission: 'plan:manage' });
}
export async function setIndirectPercentAction(input: z.input<typeof setIndirectPercentOperation.schema>) {
  return runAction(setIndirectPercentOperation.schema, input, setIndirectPercentOperation.run, {
    permission: 'settings:manage',
  });
}
export async function setTempRateAction(input: z.input<typeof setTempRateOperation.schema>) {
  return runAction(setTempRateOperation.schema, input, setTempRateOperation.run, {
    permission: 'pay:manage',
  });
}
export async function saveSignalAction(input: z.input<typeof saveSignalOperation.schema>) {
  return runAction(saveSignalOperation.schema, input, saveSignalOperation.run, { permission: 'plan:manage' });
}
export async function removeSignalAction(input: z.input<typeof removeSignalOperation.schema>) {
  return runAction(removeSignalOperation.schema, input, removeSignalOperation.run, {
    permission: 'plan:manage',
  });
}
export async function fillGapAction(input: z.input<typeof fillGapOperation.schema>) {
  return runAction(fillGapOperation.schema, input, fillGapOperation.run, { permission: 'schedule:draft' });
}

/** "Use my last 90 days": reads Pulse and changes nothing, so it also works while the plan is view only. */
export async function indirectFromPulseAction() {
  return runAction(z.object({}), {}, (_data, ctx) => readIndirectFromPulse(ctx), {
    permission: 'settings:manage',
    read: true,
    revalidate: false,
  });
}
