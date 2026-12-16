'use server';
import { z } from 'zod';
import { deleteSchedule, runScheduleGeneration, skipDate } from '@/server/domain/programs';
import { getProgramDetail } from '@/server/domain/programs';
import {
  createSchema,
  updateSchema,
  idOnly,
  endSchema,
  createScheduleOperation,
  updateScheduleOperation,
  pauseScheduleOperation,
  resumeScheduleOperation,
  endScheduleOperation,
} from '@/server/operations/schedules';
import { runAction } from './_action';
import { isoDate, programKey, uuid } from './program-schemas';

export async function createScheduleAction(input: z.input<typeof createSchema>) {
  return runAction(createScheduleOperation.schema, input, createScheduleOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function updateScheduleAction(input: z.input<typeof updateSchema>) {
  return runAction(updateScheduleOperation.schema, input, updateScheduleOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function pauseScheduleAction(input: z.input<typeof idOnly>) {
  return runAction(pauseScheduleOperation.schema, input, pauseScheduleOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}
export async function resumeScheduleAction(input: z.input<typeof idOnly>) {
  return runAction(resumeScheduleOperation.schema, input, resumeScheduleOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

/** Owners only: the schedule goes away, builds it already made stay. */
export async function deleteScheduleAction(input: z.input<typeof idOnly>) {
  return runAction(idOnly, input, (data, ctx) => deleteSchedule(ctx, data.id), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function endScheduleAction(input: z.input<typeof endSchema>) {
  return runAction(endScheduleOperation.schema, input, endScheduleOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const skipSchema = z.object({ id: uuid, date: isoDate });
export async function skipScheduleDateAction(input: z.input<typeof skipSchema>) {
  return runAction(skipSchema, input, (data, ctx) => skipDate(ctx, data.id, data.date), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const runSchema = z.object({ key: programKey });
export async function runScheduleNowAction(input: z.input<typeof runSchema>) {
  return runAction(
    runSchema,
    input,
    async (data, ctx) => {
      const detail = await getProgramDetail(ctx, data.key);
      return runScheduleGeneration(ctx, { programId: detail.id });
    },
    { permission: 'core.org.read', revalidate: false },
  );
}
