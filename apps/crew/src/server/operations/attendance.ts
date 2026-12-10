/** Attendance and time off (docs/crew/SPEC.md 4.7, 4.8, 6.1 `/attendance`, `/time-off`, `/me`). Shared by the screens and the agent endpoint. */
import 'server-only';
import { z } from 'zod';
import { excuseEvent, markCalledOut, reportMissedShift, voidEvent } from '@/server/domain/attendance';
import { cancelTimeOff, decideTimeOff, previewTimeOff, requestTimeOff } from '@/server/domain/time-off';
import {
  archiveTimeOffType,
  checkBalanceImport,
  commitBalanceImport,
  saveTimeOffType,
  setBalance,
  undoBalanceImport,
} from '@/server/domain/time-off-balances';
import { operation } from './_operation';

const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const note = z.string().max(500).nullable().optional();
const version = z.number().int().nullable().optional();

export const excuseEventOperation = operation(
  z.object({ eventId: id, excused: z.boolean(), reason: note, version }),
  (data, ctx) => excuseEvent(ctx, data),
);
export const voidEventOperation = operation(
  z.object({ eventId: id, reason: z.string().max(500), version }),
  (data, ctx) => voidEvent(ctx, data),
);
export const markCalledOutOperation = operation(
  z.object({ personId: id, workDate: isoDate, shiftId: id.nullable().optional(), note }),
  (data, ctx) => markCalledOut(ctx, data),
);
export const reportMissedShiftOperation = operation(z.object({ shiftId: id, note }), (data, ctx) =>
  reportMissedShift(ctx, data),
);

const ask = z.object({
  personId: id.nullable().optional(),
  typeId: id,
  startDate: isoDate,
  endDate: isoDate,
  minutesPerDay: z.number().int().min(1).max(1440).nullable().optional(),
  reason: note,
  approveNow: z.boolean().optional(),
  clearShifts: z.boolean().optional(),
});
export const previewTimeOffOperation = operation(ask, (data, ctx) => previewTimeOff(ctx, data));
export const requestTimeOffOperation = operation(ask, (data, ctx) => requestTimeOff(ctx, data));
export const decideTimeOffOperation = operation(
  z.object({ requestId: id, approve: z.boolean(), note, clearShifts: z.boolean().optional(), version }),
  (data, ctx) => decideTimeOff(ctx, data),
);
export const cancelTimeOffOperation = operation(z.object({ requestId: id, reason: note }), (data, ctx) =>
  cancelTimeOff(ctx, data),
);

export const setBalanceOperation = operation(
  z.object({
    personId: id,
    typeId: id,
    mode: z.enum(['set', 'adjust']),
    hours: z.number().min(-16000).max(16000),
    note,
  }),
  (data, ctx) => setBalance(ctx, data),
);
const importRow = z.object({
  number: z.string().max(40),
  type: z.string().max(60),
  hours: z.string().max(20),
  mode: z.string().max(10).nullable().optional(),
  asOf: z.string().max(40).nullable().optional(),
  note,
});
export const checkBalanceImportOperation = operation(
  z.object({ rows: z.array(importRow).min(1).max(2000), asOf: isoDate.nullable().optional() }),
  (data, ctx) => checkBalanceImport(ctx, data.rows, { asOf: data.asOf }),
);
export const commitBalanceImportOperation = operation(
  z.object({
    rows: z.array(importRow).min(1).max(2000),
    fileName: z.string().max(200).nullable().optional(),
    asOf: isoDate.nullable().optional(),
  }),
  (data, ctx) => commitBalanceImport(ctx, data),
);
export const undoBalanceImportOperation = operation(z.object({ importRef: id }), (data, ctx) =>
  undoBalanceImport(ctx, data.importRef),
);

export const saveTimeOffTypeOperation = operation(
  z.object({
    id: id.nullable().optional(),
    code: z.string().max(12),
    name: z.string().max(60),
    paid: z.boolean(),
    usesBalance: z.boolean(),
    color: z.string().max(7).nullable().optional(),
    version,
  }),
  (data, ctx) => saveTimeOffType(ctx, data),
);
export const archiveTimeOffTypeOperation = operation(z.object({ typeId: id }), (data, ctx) =>
  archiveTimeOffType(ctx, data.typeId),
);
