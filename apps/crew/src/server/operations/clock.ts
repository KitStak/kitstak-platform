/** Time clock, phone clock and labor rule operations that the screens and the agent endpoint share (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import {
  createDevice,
  IDENTIFY_MODES,
  removeDevice,
  replaceDeviceLink,
  revokeDevice,
  savePhoneClockSettings,
  saveSiteFence,
  updateDevice,
} from '@/server/domain/kiosk-devices';
import { previewLaborRules, saveLaborRules } from '@/server/domain/labor-rules';
import { phonePunch } from '@/server/domain/phone-clock';
import { PRESETS, ROUNDING_MODES } from '@/lib/time/presets';
import { PUNCH_KINDS } from '@/lib/time/segments';
import { operation } from './_operation';

const id = z.string().uuid();
const minutes = (max: number) => z.number().int().min(1).max(max).nullable();

const deviceFields = {
  name: z.string().max(80),
  identifyMode: z.enum(IDENTIFY_MODES),
  photoOnPunch: z.boolean(),
  defaultLanguage: z.enum(['en', 'es']),
  idleSeconds: z.number().int().min(5).max(300),
};
export const createDeviceOperation = operation(z.object({ siteId: id, ...deviceFields }), (data, ctx) =>
  createDevice(ctx, data),
);
export const updateDeviceOperation = operation(
  z.object({ deviceId: id, version: z.number().int().min(1), ...deviceFields }),
  (data, ctx) => updateDevice(ctx, data.deviceId, data.version, data),
);
export const revokeDeviceOperation = operation(z.object({ deviceId: id }), (data, ctx) =>
  revokeDevice(ctx, data.deviceId),
);
export const replaceDeviceLinkOperation = operation(z.object({ deviceId: id }), (data, ctx) =>
  replaceDeviceLink(ctx, data.deviceId),
);
export const removeDeviceOperation = operation(z.object({ deviceId: id }), (data, ctx) =>
  removeDevice(ctx, data.deviceId),
);

export const phoneClockSettingsOperation = operation(
  z.object({ phoneClock: z.boolean(), fenceMode: z.enum(['off', 'flag', 'block']) }),
  (data, ctx) => savePhoneClockSettings(ctx, data),
);
export const siteFenceOperation = operation(
  z.object({
    siteId: id,
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
    radiusM: z.number().int().min(25).max(5000),
  }),
  (data, ctx) => saveSiteFence(ctx, data),
);

export const ruleSetSchema = z.object({
  preset: z.enum(PRESETS),
  roundingMode: z.enum(ROUNDING_MODES),
  roundIncrementMinutes: z.union([z.literal(5), z.literal(6), z.literal(10), z.literal(15)]).nullable(),
  lateGraceMinutes: z.number().int().min(0).max(120),
  earlyOutGraceMinutes: z.number().int().min(0).max(120),
  shortBreakPaidUnderMinutes: z.number().int().min(0).max(120),
  otWeeklyMinutes: minutes(10080),
  otDailyMinutes: minutes(1440),
  dtDailyMinutes: minutes(1440),
  seventhDayRule: z.boolean(),
  breaks: z
    .array(
      z.object({
        kind: z.enum(['meal', 'rest']),
        nth: z.number().int().min(1).max(9),
        afterWorkedMinutes: z.number().int().min(0).max(1440),
        minMinutes: z.number().int().min(1).max(240),
        paid: z.boolean(),
        checked: z.boolean(),
      }),
    )
    .max(10)
    .readonly(),
});
export const saveRulesOperation = operation(
  z.object({
    siteId: id,
    effectiveFrom: z.string().max(10),
    note: z.string().max(300).nullable().optional(),
    rules: ruleSetSchema,
  }),
  (data, ctx) => saveLaborRules(ctx, data),
);
export const previewRulesOperation = operation(
  z.object({
    siteId: id,
    personId: id,
    week: z.string().max(10).nullable().optional(),
    rules: ruleSetSchema,
  }),
  (data, ctx) => previewLaborRules(ctx, data),
);

export const phonePunchOperation = operation(
  z.object({
    kind: z.enum(PUNCH_KINDS),
    breakKind: z.enum(['meal', 'rest']).nullable().optional(),
    areaId: id.nullable().optional(),
    clientRef: z.string().min(8).max(80),
    location: z
      .object({ lat: z.number(), lng: z.number(), accuracyM: z.number().min(0).max(100_000) })
      .nullable()
      .optional(),
  }),
  (data, ctx) => phonePunch(ctx, data),
);
