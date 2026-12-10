/** Time card fixes, approving and reopening weeks, and payroll exports (docs/crew/SPEC.md 4.6, 6.1 `/time`, 7.1). Shared by the screens and the agent endpoint. */
import 'server-only';
import { z } from 'zod';
import { approveWeek, reopenWeek } from '@/server/domain/approvals';
import { savePayrollCodes } from '@/server/domain/payroll-codes';
import { createPayrollExport, previewPayrollExport } from '@/server/domain/payroll-export';
import { editPunch } from '@/server/domain/punch-edits';
import { EDIT_KINDS, EDIT_REASON_CODES } from '@/lib/time/edits';
import { PAYROLL_LAYOUTS } from '@/lib/time/hours';
import { PUNCH_KINDS } from '@/lib/time/segments';
import { operation } from './_operation';

const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const editPunchOperation = operation(
  z.object({
    personId: id,
    workDate: isoDate,
    action: z.enum(EDIT_KINDS),
    punchId: id.nullable().optional(),
    kind: z.enum(PUNCH_KINDS).nullable().optional(),
    breakKind: z.enum(['meal', 'rest']).nullable().optional(),
    time: z.string().max(8).nullable().optional(),
    nextDay: z.boolean().optional(),
    areaId: id.nullable().optional(),
    siteId: id.nullable().optional(),
    reasonCode: z.enum(EDIT_REASON_CODES),
    reason: z.string().max(500),
  }),
  (data, ctx) => editPunch(ctx, data),
);

export const approveWeekOperation = operation(
  z.object({
    siteId: id,
    weekStart: isoDate,
    accepted: z.array(z.object({ personId: id, workDate: isoDate })).max(5000),
    hoursHash: z.string().max(80).nullable().optional(),
  }),
  (data, ctx) => approveWeek(ctx, data),
);

export const reopenWeekOperation = operation(
  z.object({ siteId: id, weekStart: isoDate, reason: z.string().max(500) }),
  (data, ctx) => reopenWeek(ctx, data),
);

const exportInput = z.object({
  weeks: z
    .array(z.object({ siteId: id, weekStart: isoDate }))
    .min(1)
    .max(60),
  layout: z.enum(PAYROLL_LAYOUTS),
});
export const previewExportOperation = operation(exportInput, (data, ctx) => previewPayrollExport(ctx, data));
export const createExportOperation = operation(exportInput, (data, ctx) => createPayrollExport(ctx, data));

const code = z.string().max(80).nullable().optional();
export const savePayrollCodesOperation = operation(
  z.object({
    regular: code,
    overtime: code,
    doubleTime: code,
    timeOff: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,11}$/), z.string().max(80).nullable()).optional(),
    adpCompanyCode: code,
    adpBatchId: code,
    paychexClientId: code,
  }),
  (data, ctx) => savePayrollCodes(ctx, data),
);
