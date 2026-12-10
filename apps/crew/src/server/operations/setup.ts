/** The site, area and labor class operations that both the screens and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createLaborClass, LABOR_CLASS_KINDS, updateLaborClass } from '@/server/domain/labor-classes';
import { createArea, createSite, updateArea, updateSite } from '@/server/domain/sites';
import { operation } from './_operation';

const id = z.string().uuid();

const siteSchema = z.object({
  code: z.string().max(20),
  name: z.string().max(80),
  timezone: z.string().max(64),
  weekStart: z.number().int().min(0).max(6),
  isDefault: z.boolean().optional(),
});
export const createSiteOperation = operation(siteSchema, (data, ctx) => createSite(ctx, data));
export const updateSiteOperation = operation(
  siteSchema.extend({ siteId: id, version: z.number().int().min(1) }),
  (data, ctx) => updateSite(ctx, data.siteId, data.version, data),
);

export const createAreaOperation = operation(
  z.object({ siteId: id, code: z.string().max(20), name: z.string().max(80) }),
  (data, ctx) => createArea(ctx, data),
);
export const updateAreaOperation = operation(
  z.object({
    areaId: id,
    code: z.string().max(20),
    name: z.string().max(80),
    position: z.number().int().min(0).max(1000).optional(),
  }),
  (data, ctx) => updateArea(ctx, data.areaId, data),
);

const classSchema = z.object({
  code: z.string().max(20),
  name: z.string().max(80),
  kind: z.enum(LABOR_CLASS_KINDS),
  isDefault: z.boolean().optional(),
});
export const createLaborClassOperation = operation(classSchema, (data, ctx) => createLaborClass(ctx, data));
export const updateLaborClassOperation = operation(classSchema.extend({ classId: id }), (data, ctx) =>
  updateLaborClass(ctx, data.classId, data),
);
