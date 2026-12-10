/**
 * Setup operations with an extra check for a platform API token. An edit is a patch here, because the
 * screens' own saves clear what is left out. They run inside the write's transaction, so the check and
 * the write see the same rows.
 */
import 'server-only';
import { z } from 'zod';
import { getAgency, listAgencies } from '@/server/domain/agencies';
import { listLaborClasses } from '@/server/domain/labor-classes';
import { listSitesWithAreas } from '@/server/domain/sites';
import { listTemplates } from '@/server/domain/templates';
import { conflict, forbidden, notFound } from '@/server/errors';
import { operation } from '@/server/operations/_operation';
import { agencySchema, createAgencyOperation, updateAgencyOperation } from '@/server/operations/agencies';
import { templateSchema, updateTemplateOperation } from '@/server/operations/schedule';
import {
  updateAreaOperation,
  updateLaborClassOperation,
  updateSiteOperation,
} from '@/server/operations/setup';

const id = z.string().uuid();
const none = z.object({});

function one<T extends { readonly id: string }>(rows: readonly T[], wanted: string, what: string): T {
  const row = rows.find((entry) => entry.id === wanted);
  if (!row) throw notFound(what);
  return row;
}

/* ---------------------------------------------------------------- reads */

export const sitesList = operation(none, (_data, ctx) => listSitesWithAreas(ctx));
export const laborClassesList = operation(none, (_data, ctx) => listLaborClasses(ctx));
export const agenciesList = operation(none, (_data, ctx) => listAgencies(ctx));
export const templatesList = operation(z.object({ siteId: id.optional() }), (data, ctx) =>
  listTemplates(ctx, data),
);

/* ---------------------------------------------------------------- sites, areas, labor classes */

/** The code and name only: the time zone and the first day of the week move the schedule, so a person changes those. */
export const guardedUpdateSite = operation(
  z.object({
    siteId: id,
    version: z.number().int().min(1),
    patch: updateSiteOperation.schema.pick({ code: true, name: true }).partial(),
  }),
  async ({ siteId, version, patch }, ctx) => {
    const { code, name, timezone, weekStart } = one(await listSitesWithAreas(ctx), siteId, 'That site');
    await updateSiteOperation.run({ siteId, version, code, name, timezone, weekStart, ...patch }, ctx);
    return one(await listSitesWithAreas(ctx), siteId, 'That site');
  },
);

export const guardedUpdateArea = operation(
  z.object({
    areaId: id,
    patch: updateAreaOperation.schema.pick({ code: true, name: true, position: true }).partial(),
  }),
  async ({ areaId, patch }, ctx) => {
    const read = async () =>
      one(
        (await listSitesWithAreas(ctx)).flatMap((site) => site.areas),
        areaId,
        'That area',
      );
    const { code, name, position } = await read();
    await updateAreaOperation.run({ areaId, code, name, position, ...patch }, ctx);
    return read();
  },
);

export const guardedUpdateLaborClass = operation(
  z.object({
    classId: id,
    patch: updateLaborClassOperation.schema.pick({ code: true, name: true, kind: true }).partial(),
  }),
  async ({ classId, patch }, ctx) => {
    const read = async () => one(await listLaborClasses(ctx), classId, 'That labor class');
    const { code, name, kind } = await read();
    await updateLaborClassOperation.run({ classId, code, name, kind, ...patch }, ctx);
    return read();
  },
);

/* ---------------------------------------------------------------- agencies (core.vendors, shared with Ledger) */

/** Crew's own step marks a company that is there already as an agency. A token does not touch a row another app may use. */
export const guardedCreateAgency = operation(createAgencyOperation.schema, async (data, ctx) => {
  const there = (await listAgencies(ctx)).some(
    (agency) => agency.name.trim().toLowerCase() === data.name.trim().toLowerCase(),
  );
  if (there) throw conflict('That agency is already in Crew.');
  const made = await createAgencyOperation.run(data, ctx);
  if (!made.created)
    throw conflict(
      'Another app already has a company with that name. To make it an agency too, add it in Crew.',
    );
  return made;
});

export const guardedUpdateAgency = operation(
  z.object({ vendorId: id, patch: agencySchema.omit({ notes: true }).partial() }),
  async ({ vendorId, patch }, ctx) => {
    const { agency } = await getAgency(ctx, vendorId);
    if (agency.sharedWith.length > 0)
      throw forbidden('Another app uses this company too. An API token cannot change it: do that in Crew.');
    await updateAgencyOperation.run(
      {
        vendorId,
        name: agency.name,
        email: agency.email,
        phone: agency.phone,
        notes: agency.notes,
        ...patch,
      },
      ctx,
    );
    return one(await listAgencies(ctx), vendorId, 'That agency');
  },
);

/* ---------------------------------------------------------------- shift templates */

export const guardedUpdateTemplate = operation(
  z.object({ templateId: id, patch: templateSchema.omit({ siteId: true, isDefault: true }).partial() }),
  async ({ templateId, patch }, ctx) => {
    const read = async () => one(await listTemplates(ctx), templateId, 'That template');
    const {
      siteId,
      areaId,
      code,
      name,
      startTime,
      endTime,
      unpaidBreakMinutes,
      paidBreakMinutes,
      weekdays,
      defaultHeadcount,
      color,
    } = await read();
    await updateTemplateOperation.run(
      {
        templateId,
        siteId,
        areaId,
        code,
        name,
        startTime,
        endTime,
        unpaidBreakMinutes,
        paidBreakMinutes,
        weekdays: [...weekdays],
        defaultHeadcount,
        color,
        ...patch,
      },
      ctx,
    );
    return read();
  },
);
