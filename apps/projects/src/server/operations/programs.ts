/** The programs operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createProgram, updateProgram, updateProgramSettings } from '@/server/domain/programs';
import { programWizardPayloadSchema } from '@/lib/program-types';
import { cents, isoDate, programKey, qty, uuid, version } from '@/server/actions/program-schemas';
import { operation } from './_operation';

export const updateSchema = z.object({
  key: programKey,
  patch: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(200_000).nullable().optional(),
    ownerId: uuid.optional(),
    startDate: isoDate.nullable().optional(),
    endDate: isoDate.nullable().optional(),
    color: z.string().max(32).optional(),
    icon: z.string().max(64).optional(),
    visibility: z.enum(['org', 'private']).optional(),
    healthOverride: z.enum(['on_track', 'at_risk', 'off_track']).nullable().optional(),
  }),
});
export const settingsSchema = z.object({
  key: programKey,
  expectedVersion: version,
  patch: z.object({
    unitSingular: z.string().max(24).optional(),
    unitPlural: z.string().max(24).optional(),
    timezone: z.string().max(64).optional(),
    workingDays: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
    useOrgHolidays: z.boolean().optional(),
    extraDaysOff: z.array(isoDate).max(400).optional(),
    extraWorkDays: z.array(isoDate).max(400).optional(),
    monthlyTargetCents: cents.nullable().optional(),
    dailyTargetUnits: qty.nullable().optional(),
    buildTitlePattern: z.string().max(120).optional(),
    autoStartOnOutput: z.boolean().optional(),
    autoDoneWhenFull: z.boolean().optional(),
    moneyMinRole: z.enum(['owner', 'editor', 'commenter', 'viewer']).optional(),
    hourlyTimeBasis: z.enum(['billable', 'all']).optional(),
    remindAt: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullable()
      .optional(),
  }),
});

export const createProgramOperation = operation(programWizardPayloadSchema, (data, ctx) =>
  createProgram(ctx, data),
);

export const updateProgramOperation = operation(updateSchema, (data, ctx) =>
  updateProgram(ctx, data.key, data.patch),
);

export const updateProgramSettingsOperation = operation(settingsSchema, (data, ctx) =>
  updateProgramSettings(ctx, data.key, data.patch, data.expectedVersion),
);
