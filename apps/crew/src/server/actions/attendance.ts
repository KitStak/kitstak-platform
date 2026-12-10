'use server';
/** Attendance and time off (docs/crew/SPEC.md 6.1 `/attendance`, `/time-off`, `/today`, `/me`, `/settings`). */
import type { z } from 'zod';
import {
  archiveTimeOffTypeOperation,
  cancelTimeOffOperation,
  checkBalanceImportOperation,
  commitBalanceImportOperation,
  decideTimeOffOperation,
  excuseEventOperation,
  markCalledOutOperation,
  previewTimeOffOperation,
  reportMissedShiftOperation,
  requestTimeOffOperation,
  saveTimeOffTypeOperation,
  setBalanceOperation,
  undoBalanceImportOperation,
  voidEventOperation,
} from '@/server/operations/attendance';
import { runAction } from './_action';

export async function excuseEventAction(input: z.input<typeof excuseEventOperation.schema>) {
  return runAction(excuseEventOperation.schema, input, excuseEventOperation.run);
}
export async function voidEventAction(input: z.input<typeof voidEventOperation.schema>) {
  return runAction(voidEventOperation.schema, input, voidEventOperation.run);
}
export async function markCalledOutAction(input: z.input<typeof markCalledOutOperation.schema>) {
  return runAction(markCalledOutOperation.schema, input, markCalledOutOperation.run);
}
export async function reportMissedShiftAction(input: z.input<typeof reportMissedShiftOperation.schema>) {
  return runAction(reportMissedShiftOperation.schema, input, reportMissedShiftOperation.run);
}
/** Writes nothing: works in view only too. */
export async function previewTimeOffAction(input: z.input<typeof previewTimeOffOperation.schema>) {
  return runAction(previewTimeOffOperation.schema, input, previewTimeOffOperation.run, {
    read: true,
    revalidate: false,
  });
}
export async function requestTimeOffAction(input: z.input<typeof requestTimeOffOperation.schema>) {
  return runAction(requestTimeOffOperation.schema, input, requestTimeOffOperation.run);
}
export async function decideTimeOffAction(input: z.input<typeof decideTimeOffOperation.schema>) {
  return runAction(decideTimeOffOperation.schema, input, decideTimeOffOperation.run);
}
export async function cancelTimeOffAction(input: z.input<typeof cancelTimeOffOperation.schema>) {
  return runAction(cancelTimeOffOperation.schema, input, cancelTimeOffOperation.run);
}
export async function setBalanceAction(input: z.input<typeof setBalanceOperation.schema>) {
  return runAction(setBalanceOperation.schema, input, setBalanceOperation.run);
}
/** Writes nothing: works in view only too. */
export async function checkBalanceImportAction(input: z.input<typeof checkBalanceImportOperation.schema>) {
  return runAction(checkBalanceImportOperation.schema, input, checkBalanceImportOperation.run, {
    read: true,
    revalidate: false,
  });
}
export async function commitBalanceImportAction(input: z.input<typeof commitBalanceImportOperation.schema>) {
  return runAction(commitBalanceImportOperation.schema, input, commitBalanceImportOperation.run);
}
export async function undoBalanceImportAction(input: z.input<typeof undoBalanceImportOperation.schema>) {
  return runAction(undoBalanceImportOperation.schema, input, undoBalanceImportOperation.run);
}
export async function saveTimeOffTypeAction(input: z.input<typeof saveTimeOffTypeOperation.schema>) {
  return runAction(saveTimeOffTypeOperation.schema, input, saveTimeOffTypeOperation.run);
}
export async function archiveTimeOffTypeAction(input: z.input<typeof archiveTimeOffTypeOperation.schema>) {
  return runAction(archiveTimeOffTypeOperation.schema, input, archiveTimeOffTypeOperation.run);
}
