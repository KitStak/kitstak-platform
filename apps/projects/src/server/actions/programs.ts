'use server';
import { z } from 'zod';
import {
  archiveProgram,
  copyProgram,
  deleteDraft,
  deleteProgram,
  getProgramDetail,
  restoreProgram,
  saveDraft,
  saveProgramTemplate,
  setProgramStatus,
} from '@/server/domain/programs';
import { postProjectUpdate } from '@/server/domain';
import {
  updateSchema,
  settingsSchema,
  createProgramOperation,
  updateProgramOperation,
  updateProgramSettingsOperation,
} from '@/server/operations/programs';
import { runAction } from './_action';
import { isoDate, programKey, uuid, version } from './program-schemas';

export async function createProgramAction(input: unknown) {
  return runAction(createProgramOperation.schema, input, createProgramOperation.run, {
    permission: 'project:create',
  });
}

const draftSchema = z.object({
  id: uuid.optional(),
  title: z.string().max(120),
  step: z.number().int().min(0).max(6),
  payload: z.record(z.string(), z.unknown()),
  expectedVersion: version.optional(),
});
export async function saveProgramDraftAction(input: z.input<typeof draftSchema>) {
  return runAction(
    draftSchema,
    input,
    (data, ctx) =>
      saveDraft(
        ctx,
        { id: data.id, title: data.title, step: data.step, payload: data.payload },
        data.expectedVersion,
      ),
    { permission: 'core.org.read', revalidate: false },
  );
}

export async function deleteProgramDraftAction(input: { id: string }) {
  return runAction(
    z.object({ id: uuid }),
    input,
    async (data, ctx) => {
      await deleteDraft(ctx, data.id);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}

export async function updateProgramAction(input: z.input<typeof updateSchema>) {
  return runAction(updateProgramOperation.schema, input, updateProgramOperation.run, {
    permission: 'project:update',
  });
}

const statusSchema = z.object({
  key: programKey,
  status: z.enum(['active', 'on_hold', 'completed']),
  futureBuilds: z.enum(['cancel', 'keep']).optional(),
  endsOn: isoDate.nullable().optional(),
});
export async function setProgramStatusAction(input: z.input<typeof statusSchema>) {
  return runAction(
    statusSchema,
    input,
    (data, ctx) =>
      setProgramStatus(ctx, data.key, data.status, { futureBuilds: data.futureBuilds, endsOn: data.endsOn }),
    { permission: 'project:manage_members' },
  );
}

const keyOnly = z.object({ key: programKey });
export async function archiveProgramAction(input: z.input<typeof keyOnly>) {
  return runAction(
    keyOnly,
    input,
    async (data, ctx) => {
      await archiveProgram(ctx, data.key);
      return {};
    },
    { permission: 'project:manage_members' },
  );
}
export async function restoreProgramAction(input: z.input<typeof keyOnly>) {
  return runAction(
    keyOnly,
    input,
    async (data, ctx) => {
      await restoreProgram(ctx, data.key);
      return {};
    },
    { permission: 'core.org.read' },
  );
}
export async function deleteProgramAction(input: z.input<typeof keyOnly>) {
  return runAction(
    keyOnly,
    input,
    async (data, ctx) => {
      await deleteProgram(ctx, data.key);
      return {};
    },
    { permission: 'project:delete' },
  );
}

const copySchema = z.object({
  key: programKey,
  name: z.string().trim().min(1).max(120),
  newKey: programKey,
  startDate: isoDate,
  include: z.object({
    variants: z.boolean().optional(),
    priceCard: z.boolean().optional(),
    schedules: z.boolean().optional(),
    members: z.boolean().optional(),
    links: z.boolean().optional(),
  }),
});
export async function copyProgramAction(input: z.input<typeof copySchema>) {
  return runAction(
    copySchema,
    input,
    (data, ctx) =>
      copyProgram(ctx, data.key, {
        name: data.name,
        key: data.newKey,
        startDate: data.startDate,
        include: data.include,
      }),
    { permission: 'project:create' },
  );
}

const templateSchema = z.object({
  key: programKey,
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullable().optional(),
});
export async function saveProgramTemplateAction(input: z.input<typeof templateSchema>) {
  return runAction(
    templateSchema,
    input,
    (data, ctx) => saveProgramTemplate(ctx, data.key, { name: data.name, description: data.description }),
    { permission: 'template:manage', revalidate: false },
  );
}

export async function updateProgramSettingsAction(input: z.input<typeof settingsSchema>) {
  return runAction(updateProgramSettingsOperation.schema, input, updateProgramSettingsOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const updatePostSchema = z.object({
  key: programKey,
  health: z.enum(['on_track', 'at_risk', 'off_track']),
  body: z.string().trim().min(1, 'Write a short update.').max(20_000),
});
export async function postProgramUpdateAction(input: z.input<typeof updatePostSchema>) {
  return runAction(
    updatePostSchema,
    input,
    async (data, ctx) => {
      const detail = await getProgramDetail(ctx, data.key);
      const posted = await postProjectUpdate(ctx, detail.id, { health: data.health, note: data.body });
      return posted.update;
    },
    { permission: 'project:update', revalidate: false },
  );
}
