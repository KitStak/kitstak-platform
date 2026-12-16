'use server';
/** Time card fixes, approving and reopening weeks, and payroll exports (docs/crew/SPEC.md 6.1 `/time`, `/time/fixes`, `/time/export`). */
import type { z } from 'zod';
import {
  approveWeekOperation,
  createExportOperation,
  editPunchOperation,
  previewExportOperation,
  reopenWeekOperation,
  savePayrollCodesOperation,
} from '@/server/operations/time';
import { runAction } from './_action';

export async function editPunchAction(input: z.input<typeof editPunchOperation.schema>) {
  return runAction(editPunchOperation.schema, input, editPunchOperation.run, { permission: 'punch:edit' });
}
export async function approveWeekAction(input: z.input<typeof approveWeekOperation.schema>) {
  return runAction(approveWeekOperation.schema, input, approveWeekOperation.run, {
    permission: 'hours:approve',
  });
}
export async function reopenWeekAction(input: z.input<typeof reopenWeekOperation.schema>) {
  return runAction(reopenWeekOperation.schema, input, reopenWeekOperation.run, { permission: 'week:reopen' });
}
/** Writes nothing: works in view only too. */
export async function previewExportAction(input: z.input<typeof previewExportOperation.schema>) {
  return runAction(previewExportOperation.schema, input, previewExportOperation.run, {
    permission: 'export:payroll',
    read: true,
    revalidate: false,
  });
}
export async function createExportAction(input: z.input<typeof createExportOperation.schema>) {
  return runAction(createExportOperation.schema, input, createExportOperation.run, {
    permission: 'export:payroll',
  });
}
export async function savePayrollCodesAction(input: z.input<typeof savePayrollCodesOperation.schema>) {
  return runAction(savePayrollCodesOperation.schema, input, savePayrollCodesOperation.run, {
    permission: 'export:payroll',
    revalidate: false,
  });
}
