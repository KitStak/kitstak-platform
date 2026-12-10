/** The projects operations that both the server actions and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { archiveProject, createProject, instantiateTemplate, updateProject } from '@/server/domain';
import {
  color,
  icon,
  jsonObject,
  name,
  nullableDate,
  projectHealth,
  projectRole,
  projectStatus,
  projectVisibility,
  richText,
  uuid,
} from '@/server/actions/schemas';
import { operation } from './_operation';

export const key = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'Use 2-6 letters or numbers, starting with a letter.');
export const projectFields = {
  name: name(120),
  key: key.optional(),
  description: richText.optional(),
  spaceId: uuid.nullable().optional(),
  ownerId: uuid.nullable().optional(),
  status: projectStatus.optional(),
  health: projectHealth.optional(),
  startDate: nullableDate.optional(),
  dueDate: nullableDate.optional(),
  color: color.optional(),
  icon: icon.optional(),
  visibility: projectVisibility.optional(),
  crmCustomerId: uuid.nullable().optional(),
  crmItemId: uuid.nullable().optional(),
  wmsRef: jsonObject.nullable().optional(),
  members: z
    .array(z.object({ userId: uuid, role: projectRole }))
    .max(200)
    .optional(),
};
export const createSchema = z.object({
  ...projectFields,
  /** `builtin:<slug>` or an org template id. Omit for a blank project. */
  templateId: z.string().min(1).max(80).optional(),
  includeTemplateTasks: z.boolean().optional(),
});
export const updateSchema = z.object({
  projectId: uuid,
  patch: z
    .object({
      ...projectFields,
      name: name(120).optional(),
      healthNote: z.string().max(500).nullable().optional(),
      settings: jsonObject.optional(),
    })
    .omit({ members: true }),
});
export const archiveSchema = z.object({ projectId: uuid, archived: z.boolean() });

export const createProjectOperation = operation(createSchema, (data, ctx) => {
  const { templateId, includeTemplateTasks, ...rest } = data;
  return templateId
    ? instantiateTemplate(ctx, templateId, { ...rest, includeTasks: includeTemplateTasks ?? true })
    : createProject(ctx, rest);
});

export const updateProjectOperation = operation(updateSchema, (data, ctx) =>
  updateProject(ctx, data.projectId, data.patch),
);

export const archiveProjectOperation = operation(archiveSchema, (data, ctx) =>
  archiveProject(ctx, data.projectId, data.archived),
);
