/**
 * `POST /api/replenishment/run` `{ locationIds, jobTypeId? }`: replenish the chosen pick face
 * locations now (F-24), with the permission that runs a Replenishment wave rule. Pick faces that
 * already have an open replenishment task are skipped; each location gets its own answer.
 */
import { defineRoute } from '@/server/api/define-route';
import { withM03Actor } from '@/server/repositories/jobs-actor';
import { domainCtx } from '@/server/repositories/platform-common';
import { replenishNow, replenishNowSchema } from '@/server/repositories/replenish-now';

export const POST = defineRoute({
  permission: 'automation.wave_rules.run',
  body: replenishNowSchema,
  handler: async ({ db, auth, actor, body }) =>
    await withM03Actor(db, actor, auth, async () => await replenishNow(db, domainCtx(actor, auth), body)),
});
