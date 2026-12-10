import { z } from 'zod';
import { withApi } from '@/server/api';
import { linkDealPulseJob } from '@/server/services/pulse-bridge';
import { created, svc, uuidParams } from '../../../../../_lib/route-helpers';

const params = uuidParams('itemId');

/** Link a Pulse job that already exists to this deal (F-11). The service checks the Pulse role and the client. */
export const POST = withApi(
  { permission: 'item:read', params, body: z.object({ jobId: z.uuid('Pick a job') }).strict() },
  async (ctx) => created(await linkDealPulseJob(svc(ctx), ctx.params.itemId, ctx.body.jobId)),
);
