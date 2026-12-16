'use server';
import { z } from 'zod';
import { refreshLinks } from '@/server/domain';
import { crmRecordPrefill } from '@/server/integrations/crm';
import { addSchema, idSchema, addLinkOperation, removeLinkOperation } from '@/server/operations/links';
import { runAction } from './_action';
import { uuid } from './schemas';

export async function addLinkAction(input: z.input<typeof addSchema>) {
  return runAction(addLinkOperation.schema, input, addLinkOperation.run, { permission: 'core.org.read' });
}

export async function removeLinkAction(input: z.input<typeof idSchema>) {
  return runAction(removeLinkOperation.schema, input, removeLinkOperation.run, {
    permission: 'core.org.read',
  });
}

const refreshSchema = z.union([z.object({ taskId: uuid }), z.object({ projectId: uuid })]);
export async function refreshLinksAction(input: z.input<typeof refreshSchema>) {
  return runAction(refreshSchema, input, (data, ctx) => refreshLinks(ctx, data), {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const crmPrefillSchema = z.object({ itemId: uuid });
/** The name and linked client of a CRM deal or account picked on a new project (F-29). Reads only. */
export async function crmRecordPrefillAction(input: z.input<typeof crmPrefillSchema>) {
  return runAction(crmPrefillSchema, input, (data, ctx) => crmRecordPrefill(ctx, data.itemId), {
    permission: 'core.org.read',
    read: true,
    revalidate: false,
  });
}
