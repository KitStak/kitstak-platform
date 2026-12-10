/** The settings operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createSite, updateSite } from '@/server/domain';
import { code, name, uuid } from '@/server/actions/schemas';
import { operation } from './_operation';

export const siteFields = {
  code: code.nullable().optional(),
  name: name(120),
  timezone: z.string().min(1).max(64),
  isDefault: z.boolean().optional(),
};
export const createSiteSchema = z.object(siteFields);
export const updateSiteSchema = z.object({
  siteId: uuid,
  patch: z.object({ ...siteFields, archived: z.boolean() }).partial(),
});

export const createSiteOperation = operation(createSiteSchema, (data, ctx) => createSite(ctx, data));

export const updateSiteOperation = operation(updateSiteSchema, (data, ctx) =>
  updateSite(ctx, data.siteId, data.patch),
);
