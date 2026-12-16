'use server';
import { z } from 'zod';
import {
  bringCrewWages,
  previewCrewWages,
  runSync,
  setLinkImportsTime,
  syncCrewNow,
  syncLedgerNow,
} from '@/server/domain';
import { runAction } from './_action';
import { uuid } from './schemas';

const syncSchema = z.object({ source: z.enum(['crm', 'wms', 'projects', 'all']) });
/** "Sync now": pulls one connected app, or all of them. Safe to run again: nothing is counted twice. */
export async function syncNowAction(input: z.input<typeof syncSchema>) {
  return runAction(syncSchema, input, (data, ctx) => runSync(ctx, data.source), { permission: 'job:manage' });
}

const importsTimeSchema = z.object({ linkId: uuid, importsTime: z.boolean() });
/** Count (or stop counting) a linked project's logged time as this job's labor hours. */
export async function setLinkImportsTimeAction(input: z.input<typeof importsTimeSchema>) {
  return runAction(
    importsTimeSchema,
    input,
    (data, ctx) => setLinkImportsTime(ctx, data.linkId, data.importsTime),
    { permission: 'job:manage' },
  );
}

const emptySchema = z.object({}).strict();
/** "Sync now" on the KitStak Crew card: pulls approved Crew hours into paid hours. */
export async function syncCrewNowAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => syncCrewNow(ctx), { permission: 'job:manage' });
}

/** The preview of "Bring labor classes and wages from Crew". Reads only. */
export async function previewCrewWagesAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => previewCrewWages(ctx), {
    permission: 'rate:manage',
    revalidate: false,
  });
}

/** Saves the classes and rates from Crew, then Crew stops using its own wages. */
export async function bringCrewWagesAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => bringCrewWages(ctx), { permission: 'rate:manage' });
}

/** "Sync now" on the KitStak Ledger card: brings sent invoices in as billed and approved bills as costs. */
export async function syncLedgerNowAction(input: z.input<typeof emptySchema> = {}) {
  return runAction(emptySchema, input, (_data, ctx) => syncLedgerNow(ctx), { permission: 'job:manage' });
}
