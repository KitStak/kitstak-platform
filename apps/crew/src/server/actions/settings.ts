'use server';
/** Settings actions: General, Sites and areas, Labor classes, People and roles (docs/crew/SPEC.md 6.1 `/settings`). */
import { z } from 'zod';
import { CREW_ROLES } from '@kitstak/crew-bridge';
import { archiveLaborClass } from '@/server/domain/labor-classes';
import { setMemberRole } from '@/server/domain/roles';
import { archiveArea, archiveSite, updateGeneralSettings } from '@/server/domain/sites';
import { setScheduleEmail } from '@/server/domain/notices';
import { clearSampleData, loadSampleData } from '@/server/domain/sample-data';
import {
  createAreaOperation,
  createLaborClassOperation,
  createSiteOperation,
  updateAreaOperation,
  updateLaborClassOperation,
  updateSiteOperation,
} from '@/server/operations/setup';
import { runAction } from './_action';

const id = z.string().uuid();

const generalSchema = z.object({
  weekStart: z.number().int().min(0).max(6),
  pinLength: z.union([z.literal(4), z.literal(6)]),
  numberPrefixTemp: z.string().max(8),
  defaultMemberRole: z.string(),
  defaultTimezone: z.string().max(64),
  agencyLinks: z.boolean(),
});
export async function updateGeneralSettingsAction(input: z.input<typeof generalSchema>) {
  return runAction(
    generalSchema,
    input,
    async (data, ctx) => {
      await updateGeneralSettings(ctx, data);
      return { ok: true };
    },
    { permission: 'settings:manage' },
  );
}

export async function createSiteAction(input: z.input<typeof createSiteOperation.schema>) {
  return runAction(createSiteOperation.schema, input, createSiteOperation.run, {
    permission: 'settings:manage',
  });
}
export async function updateSiteAction(input: z.input<typeof updateSiteOperation.schema>) {
  return runAction(updateSiteOperation.schema, input, updateSiteOperation.run, {
    permission: 'settings:manage',
  });
}
const siteIdSchema = z.object({ siteId: id });
export async function archiveSiteAction(input: z.input<typeof siteIdSchema>) {
  return runAction(siteIdSchema, input, (data, ctx) => archiveSite(ctx, data.siteId), {
    permission: 'settings:manage',
  });
}

export async function createAreaAction(input: z.input<typeof createAreaOperation.schema>) {
  return runAction(createAreaOperation.schema, input, createAreaOperation.run, {
    permission: 'settings:manage',
  });
}
export async function updateAreaAction(input: z.input<typeof updateAreaOperation.schema>) {
  return runAction(updateAreaOperation.schema, input, updateAreaOperation.run, {
    permission: 'settings:manage',
  });
}
const areaIdSchema = z.object({ areaId: id });
export async function archiveAreaAction(input: z.input<typeof areaIdSchema>) {
  return runAction(areaIdSchema, input, (data, ctx) => archiveArea(ctx, data.areaId), {
    permission: 'settings:manage',
  });
}

export async function createLaborClassAction(input: z.input<typeof createLaborClassOperation.schema>) {
  return runAction(createLaborClassOperation.schema, input, createLaborClassOperation.run, {
    permission: 'settings:manage',
  });
}
export async function updateLaborClassAction(input: z.input<typeof updateLaborClassOperation.schema>) {
  return runAction(updateLaborClassOperation.schema, input, updateLaborClassOperation.run, {
    permission: 'settings:manage',
  });
}
const classIdSchema = z.object({ classId: id });
export async function archiveLaborClassAction(input: z.input<typeof classIdSchema>) {
  return runAction(classIdSchema, input, (data, ctx) => archiveLaborClass(ctx, data.classId), {
    permission: 'settings:manage',
  });
}

const roleSchema = z.object({
  userId: id,
  role: z.enum(CREW_ROLES),
  siteIds: z.array(id).max(50).nullable().optional(),
});
export async function setMemberRoleAction(input: z.input<typeof roleSchema>) {
  return runAction(roleSchema, input, (data, ctx) => setMemberRole(ctx, data), {
    permission: 'roles:manage',
  });
}

const emailSchema = z.object({ on: z.boolean() });
export async function setScheduleEmailAction(input: z.input<typeof emailSchema>) {
  return runAction(emailSchema, input, (data, ctx) => setScheduleEmail(ctx, data.on), {
    permission: 'settings:manage',
  });
}

const emptySchema = z.object({});
export async function loadSampleDataAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => loadSampleData(ctx), { permission: 'sample:manage' });
}
export async function clearSampleDataAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => clearSampleData(ctx), { permission: 'sample:manage' });
}
