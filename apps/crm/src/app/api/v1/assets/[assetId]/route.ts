import { z } from 'zod';
import { withApi } from '@/server/api';
import { ASSET_ID_RE, readImageAsset } from '@/server/services/admin-assets';

/**
 * Serve an uploaded image to the people who may see it (see `services/admin-assets.ts`): a logo
 * to its organization's members, a profile photo to everyone who shares an organization with its
 * owner. Anyone else gets the same 404 as for a missing asset. No org header: `<img>` sends none.
 */
export const GET = withApi(
  { permission: 'session', org: 'none', params: z.object({ assetId: z.string().regex(ASSET_ID_RE) }) },
  async (ctx) => {
    const asset = await readImageAsset(ctx.params.assetId, ctx.user.id, ctx.db);
    return new Response(Buffer.from(asset.body), {
      status: 200,
      headers: {
        'Content-Type': asset.mime,
        // Short, so someone who loses access stops seeing the image within minutes.
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  },
);
