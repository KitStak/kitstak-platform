'use server';
/** Connected apps actions (docs/crew/SPEC.md 8.1 `/settings/apps`): Sync now, the site map and the person to WMS user link. */
import { z } from 'zod';
import { linkPersonToWms, linkSite } from '@/server/integrations/connected-apps';
import { syncNow } from '@/server/integrations/sync';
import { runAction } from './_action';

const syncSchema = z.object({ app: z.enum(['pulse', 'projects', 'wms', 'crm', 'all']) }).strict();
export async function syncNowAction(input: z.input<typeof syncSchema>) {
  return runAction(syncSchema, input, async (data, ctx) => syncNow(ctx, data.app), {
    permission: 'settings:manage',
  });
}

const linkSiteSchema = z
  .object({
    siteId: z.string().uuid(),
    pulseSiteId: z.string().uuid().nullable(),
    wmsWarehouseId: z.string().min(1).max(64).nullable(),
  })
  .strict();
export async function linkSiteAction(input: z.input<typeof linkSiteSchema>) {
  return runAction(
    linkSiteSchema,
    input,
    async (data, ctx) => {
      await linkSite(ctx, data);
      return { ok: true };
    },
    { permission: 'settings:manage' },
  );
}

const linkPersonSchema = z
  .object({ personId: z.string().uuid(), wmsUserId: z.string().min(1).max(64).nullable() })
  .strict();
export async function linkPersonToWmsAction(input: z.input<typeof linkPersonSchema>) {
  return runAction(
    linkPersonSchema,
    input,
    async (data, ctx) => {
      await linkPersonToWms(ctx, data);
      return { ok: true };
    },
    { permission: 'settings:manage' },
  );
}
