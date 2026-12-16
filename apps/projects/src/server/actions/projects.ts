'use server';
import { z } from 'zod';
import {
  addProjectMembers,
  deleteProject,
  duplicateProject,
  removeProjectMember,
  reorderProject,
  restoreProject,
  saveProjectAsTemplate,
  starProject,
  suggestKey,
  updateProjectMemberRole,
} from '@/server/domain';
import {
  key,
  createSchema,
  updateSchema,
  archiveSchema,
  createProjectOperation,
  updateProjectOperation,
  archiveProjectOperation,
} from '@/server/operations/projects';
import { runAction } from './_action';
import { name, projectRole, rank, uuid } from './schemas';

export type CreateProjectActionInput = z.input<typeof createSchema>;

/** Create a blank project or one from a template. Returns ProjectDetail (navigate to /p/<key>). */
export async function createProjectAction(input: CreateProjectActionInput) {
  return runAction(createProjectOperation.schema, input, createProjectOperation.run, {
    permission: 'project:create',
  });
}

export async function updateProjectAction(input: z.input<typeof updateSchema>) {
  return runAction(updateProjectOperation.schema, input, updateProjectOperation.run, {
    permission: 'project:update',
  });
}

export async function archiveProjectAction(input: z.input<typeof archiveSchema>) {
  return runAction(archiveProjectOperation.schema, input, archiveProjectOperation.run, {
    permission: 'project:update',
  });
}

const idSchema = z.object({ projectId: uuid });
export async function deleteProjectAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteProject(ctx, data.projectId), {
    permission: 'project:delete',
  });
}
export async function restoreProjectAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => restoreProject(ctx, data.projectId), {
    permission: 'core.org.read',
  });
}

const duplicateSchema = z.object({
  projectId: uuid,
  name: name(120),
  key: key.optional(),
  includeTasks: z.boolean().optional(),
});
export async function duplicateProjectAction(input: z.input<typeof duplicateSchema>) {
  return runAction(duplicateSchema, input, (data, ctx) => duplicateProject(ctx, data.projectId, data), {
    permission: 'project:create',
  });
}

const starSchema = z.object({ projectId: uuid, starred: z.boolean() });
export async function starProjectAction(input: z.input<typeof starSchema>) {
  return runAction(starSchema, input, (data, ctx) => starProject(ctx, data.projectId, data.starred), {
    permission: 'project:read',
  });
}

const reorderSchema = z.object({ projectId: uuid, position: rank, spaceId: uuid.nullable().optional() });
export async function reorderProjectAction(input: z.input<typeof reorderSchema>) {
  return runAction(
    reorderSchema,
    input,
    (data, ctx) => reorderProject(ctx, data.projectId, data.position, data.spaceId),
    { permission: 'project:update' },
  );
}

const membersSchema = z.object({
  projectId: uuid,
  members: z
    .array(z.object({ userId: uuid, role: projectRole }))
    .min(1)
    .max(200),
});
export async function addProjectMembersAction(input: z.input<typeof membersSchema>) {
  return runAction(
    membersSchema,
    input,
    (data, ctx) => addProjectMembers(ctx, data.projectId, data.members),
    { permission: 'project:manage_members' },
  );
}

const roleSchema = z.object({ projectId: uuid, userId: uuid, role: projectRole });
export async function updateProjectMemberRoleAction(input: z.input<typeof roleSchema>) {
  return runAction(
    roleSchema,
    input,
    (data, ctx) => updateProjectMemberRole(ctx, data.projectId, data.userId, data.role),
    { permission: 'project:manage_members' },
  );
}

const removeSchema = z.object({ projectId: uuid, userId: uuid });
export async function removeProjectMemberAction(input: z.input<typeof removeSchema>) {
  return runAction(
    removeSchema,
    input,
    (data, ctx) => removeProjectMember(ctx, data.projectId, data.userId),
    { permission: 'project:read' },
  );
}

const templateSchema = z.object({
  projectId: uuid,
  name: name(120),
  description: z.string().max(1000).nullable().optional(),
  category: z.string().max(60).optional(),
  includeTasks: z.boolean().optional(),
});
export async function saveProjectAsTemplateAction(input: z.input<typeof templateSchema>) {
  return runAction(templateSchema, input, (data, ctx) => saveProjectAsTemplate(ctx, data.projectId, data), {
    permission: 'template:manage',
  });
}

const suggestSchema = z.object({ name: z.string().max(120) });
/** Suggested free project key for a name ("Warehouse go-live" → "WGL"). */
export async function suggestProjectKeyAction(input: z.input<typeof suggestSchema>) {
  return runAction(suggestSchema, input, (data, ctx) => suggestKey(ctx, data.name), {
    permission: 'core.org.read',
    revalidate: false,
    read: true,
  });
}
