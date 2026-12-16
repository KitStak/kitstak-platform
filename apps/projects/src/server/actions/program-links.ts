'use server';
import { z } from 'zod';
import { linkPulseJob, unlinkPulseJob } from '@/server/domain/programs';
import {
  linkSchema,
  unlinkSchema,
  linkRecordOperation,
  unlinkRecordOperation,
} from '@/server/operations/program-links';
import { runAction } from './_action';
import { programKey, uuid } from './program-schemas';

export async function linkRecordAction(input: z.input<typeof linkSchema>) {
  return runAction(linkRecordOperation.schema, input, linkRecordOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function unlinkRecordAction(input: z.input<typeof unlinkSchema>) {
  return runAction(unlinkRecordOperation.schema, input, unlinkRecordOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const targetSchema = z.union([
  z.object({ programKey, jobId: uuid }),
  z.object({ buildId: uuid, jobId: uuid }),
]);
export async function linkPulseJobAction(input: z.input<typeof targetSchema>) {
  return runAction(
    targetSchema,
    input,
    (data, ctx) =>
      linkPulseJob(
        ctx,
        'programKey' in data ? { programKey: data.programKey } : { buildId: data.buildId },
        data.jobId,
      ),
    { permission: 'core.org.read', revalidate: false },
  );
}

const unlinkJobSchema = z.union([z.object({ programKey }), z.object({ buildId: uuid })]);
export async function unlinkPulseJobAction(input: z.input<typeof unlinkJobSchema>) {
  return runAction(
    unlinkJobSchema,
    input,
    (data, ctx) =>
      unlinkPulseJob(ctx, 'programKey' in data ? { programKey: data.programKey } : { buildId: data.buildId }),
    { permission: 'core.org.read', revalidate: false },
  );
}
