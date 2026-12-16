'use server';
/** Agency actions (docs/crew/SPEC.md 6.1 `/people/agencies`). */
import { z } from 'zod';
import {
  acceptSubmissions,
  archiveAgency,
  createAgencyLink,
  rejectSubmissions,
  revokeAgencyLink,
} from '@/server/domain/agencies';
import { createAgencyOperation, updateAgencyOperation } from '@/server/operations/agencies';
import { runAction } from './_action';

const id = z.string().uuid();

export async function createAgencyAction(input: z.input<typeof createAgencyOperation.schema>) {
  return runAction(createAgencyOperation.schema, input, createAgencyOperation.run, {
    permission: 'person:manage',
  });
}

export async function updateAgencyAction(input: z.input<typeof updateAgencyOperation.schema>) {
  return runAction(updateAgencyOperation.schema, input, updateAgencyOperation.run, {
    permission: 'person:manage',
  });
}

const vendorSchema = z.object({ vendorId: id });
export async function archiveAgencyAction(input: z.input<typeof vendorSchema>) {
  return runAction(vendorSchema, input, (data, ctx) => archiveAgency(ctx, data.vendorId), {
    permission: 'person:manage',
  });
}

const linkSchema = z.object({
  vendorId: id,
  siteId: id,
  days: z.number().int().min(1).max(60).optional(),
  maxPeople: z.number().int().min(1).max(500).optional(),
});
/** The token comes back once; the page shows it and never again. */
export async function createAgencyLinkAction(input: z.input<typeof linkSchema>) {
  return runAction(linkSchema, input, (data, ctx) => createAgencyLink(ctx, data.vendorId, data), {
    permission: 'person:manage',
  });
}

const linkIdSchema = z.object({ linkId: id });
export async function revokeAgencyLinkAction(input: z.input<typeof linkIdSchema>) {
  return runAction(linkIdSchema, input, (data, ctx) => revokeAgencyLink(ctx, data.linkId), {
    permission: 'person:manage',
  });
}

const decideSchema = z.object({ submissionIds: z.array(id).min(1).max(500) });
export async function acceptSubmissionsAction(input: z.input<typeof decideSchema>) {
  return runAction(decideSchema, input, (data, ctx) => acceptSubmissions(ctx, data.submissionIds), {
    permission: 'person:manage',
  });
}
export async function rejectSubmissionsAction(input: z.input<typeof decideSchema>) {
  return runAction(decideSchema, input, (data, ctx) => rejectSubmissions(ctx, data.submissionIds), {
    permission: 'person:manage',
  });
}
