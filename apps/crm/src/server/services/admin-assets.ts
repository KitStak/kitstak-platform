import { restrictedLogin, runAsActor } from '@kitstak/db/request-pool';
import { env } from '@/server/env';
/**
 * Small image assets (profile photos, organization logos). Stored in the object store under
 * `assets/<uuid>.<ext>`; the id is server-generated, so user input never reaches storage.
 * Content is verified by magic bytes, not by the declared MIME type.
 *
 * Who may see one is recorded at upload (`crm.assets`, fix list F-111), never read from where
 * the link is used (a person can point their own photo at any link):
 *  - uploaded inside an organization (a logo): the members of that organization,
 *  - uploaded outside one (a profile photo, shown in every organization of its owner): the
 *    uploader and everyone who shares an organization with them.
 * A deactivated member (`member.role` starting `deactivated:`) counts as gone.
 * Anyone else gets the same "not found" as for a missing asset, so ids reveal nothing.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Executor } from '@/server/db';
import { assets } from '@/server/db/schema';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from '@/server/http/errors';
import { objectStore } from '@/server/storage';
import type { UploadedAssetDto } from './admin-contracts';

export const ASSET_MAX_BYTES = 2 * 1024 * 1024;

const TYPES = {
  png: {
    mime: 'image/png',
    sniff: (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  jpg: { mime: 'image/jpeg', sniff: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif: { mime: 'image/gif', sniff: (b: Uint8Array) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 },
  webp: {
    mime: 'image/webp',
    sniff: (b: Uint8Array) =>
      b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45,
  },
} as const;
type Ext = keyof typeof TYPES;

export const ASSET_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

export function detectImage(bytes: Uint8Array): Ext | null {
  for (const [ext, type] of Object.entries(TYPES) as [Ext, (typeof TYPES)[Ext]][]) {
    if (type.sniff(bytes)) return ext;
  }
  return null;
}

/** The uploader, and the organization the upload belongs to (null for a profile photo). */
export interface AssetOwner {
  readonly userId: string;
  readonly orgId: string | null;
}

export async function saveImageAsset(
  file: File,
  owner: AssetOwner,
  executor: Executor,
): Promise<UploadedAssetDto> {
  if (file.size === 0) throw new BadRequestError('The file is empty');
  if (file.size > ASSET_MAX_BYTES) throw new PayloadTooLargeError(ASSET_MAX_BYTES);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = detectImage(bytes);
  if (!ext) throw new BadRequestError('Upload a PNG, JPG, GIF or WebP image');
  const id = `${randomUUID()}.${ext}`;
  await objectStore().put(`assets/${id}`, bytes, TYPES[ext].mime);
  await runAsActor(owner.userId, async () => {
    await executor.insert(assets).values({ id, orgId: owner.orgId, uploadedBy: owner.userId });
  });
  return { url: `/api/v1/assets/${id}`, mime: TYPES[ext].mime, size: bytes.byteLength };
}

/** Whether `viewerId` may see asset `id` (rules at the top of this file). */
export async function canViewAsset(executor: Executor, id: string, viewerId: string): Promise<boolean> {
  if (restrictedLogin(env.DATABASE_URL)) {
    return runAsActor(viewerId, async () => {
      const visible = await executor.execute<{ allowed: boolean }>(
        sql`select core.crm_asset_visible(${id},${viewerId}::uuid) as allowed`,
      );
      return visible.rows[0]?.allowed === true;
    });
  }
  const result = await executor.execute(sql`
    select 1
      from crm.assets a
     where a.id = ${id}
       and (
         (a.org_id is not null and exists (
           select 1 from core.member m
            where m.organization_id = a.org_id and m.user_id = ${viewerId}::uuid
              and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:'
         ))
         or (a.org_id is null and a.uploaded_by is not null and (
           a.uploaded_by = ${viewerId}::uuid
           or exists (
             select 1
               from core.member mine
               join core.member theirs on theirs.organization_id = mine.organization_id
              where mine.user_id = ${viewerId}::uuid and theirs.user_id = a.uploaded_by
                and lower(mine.role) !~ '(^|,)[[:space:]]*deactivated:' and lower(theirs.role) !~ '(^|,)[[:space:]]*deactivated:'
           )
         ))
       )
     limit 1
  `);
  return result.rows.length > 0;
}

/** The bytes of asset `id` for `viewerId`; "not found" alike when it is missing or not theirs. */
export async function readImageAsset(
  id: string,
  viewerId: string,
  executor: Executor,
): Promise<{ body: Uint8Array; mime: string }> {
  if (!ASSET_ID_RE.test(id)) throw new NotFoundError('Asset');
  if (!(await canViewAsset(executor, id, viewerId))) throw new NotFoundError('Asset');
  const ext = id.slice(id.lastIndexOf('.') + 1) as Ext;
  const body = await objectStore().get(`assets/${id}`);
  if (!body) throw new NotFoundError('Asset');
  return { body, mime: TYPES[ext].mime };
}
