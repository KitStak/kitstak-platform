/**
 * Image assets (`/api/v1/assets/<id>`) are seen only by the people they belong to (fix list
 * F-111): a logo by its organization's members, a profile photo by everyone who shares an
 * organization with its owner. Anyone else gets the same "not found" as for a missing asset.
 * Against the dev Postgres (isolated throwaway orgs); the object store is kept in memory.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, databaseAvailable, type TestOrg } from './db-fixture';

const stored = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('@/server/storage', () => ({
  objectStore: () => ({
    put: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
    },
    get: async (key: string) => stored.get(key) ?? null,
    delete: async (key: string) => {
      stored.delete(key);
    },
  }),
}));

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const pngFile = () => new File([PNG], 'logo.png', { type: 'image/png' });
const idOf = (url: string) => url.slice('/api/v1/assets/'.length);

describe.skipIf(!available)('image assets are scoped to their organization (integration)', async () => {
  const { eq } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const schema = await import('@/server/db/schema');
  const { NotFoundError } = await import('@/server/http/errors');
  const { readImageAsset, saveImageAsset } = await import('../admin-assets');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let orgA: TestOrg;
  let orgB: TestOrg;
  const user = (org: TestOrg, key: string) => {
    const entry = org.users[key];
    if (!entry) throw new Error(`unknown test user ${key}`);
    return entry.id;
  };

  /** What a missing asset answers, to compare refusals against (no existence leak). */
  const missing = async () => {
    const error = await readImageAsset(
      '00000000-0000-4000-8000-000000000000.png',
      user(orgA, 'rep'),
      db,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    return error as InstanceType<typeof NotFoundError>;
  };

  const expectHidden = async (id: string, viewerId: string) => {
    const error = await readImageAsset(id, viewerId, db).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    const reference = await missing();
    expect((error as InstanceType<typeof NotFoundError>).status).toBe(404);
    expect((error as InstanceType<typeof NotFoundError>).toBody()).toEqual(reference.toBody());
  };

  beforeAll(async () => {
    fixture = await createTestOrgs([
      { key: 'asa', users: { owner: 'owner', rep: 'member' } },
      { key: 'asb', users: { owner: 'owner', rep: 'member', both: 'member' } },
    ]);
    orgA = fixture.orgs.asa as TestOrg;
    orgB = fixture.orgs.asb as TestOrg;
    // `both` is in org B and also in org A.
    await db.insert(schema.member).values({
      organizationId: orgA.orgId,
      userId: user(orgB, 'both'),
      role: 'member',
      createdAt: new Date(),
    });
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it("does not show org B's logo to a member of org A, and shows it to org B's members", async () => {
    const logo = await saveImageAsset(pngFile(), { userId: user(orgB, 'owner'), orgId: orgB.orgId }, db);
    const id = idOf(logo.url);

    await expectHidden(id, user(orgA, 'owner'));
    await expectHidden(id, user(orgA, 'rep'));

    const seen = await readImageAsset(id, user(orgB, 'rep'), db);
    expect(seen.mime).toBe('image/png');
    expect(Array.from(seen.body)).toEqual(Array.from(PNG));
    await expect(readImageAsset(id, user(orgB, 'both'), db)).resolves.toMatchObject({ mime: 'image/png' });
  });

  it('shows a profile photo to everyone who shares an organization with its owner, and no one else', async () => {
    const onlyB = idOf((await saveImageAsset(pngFile(), { userId: user(orgB, 'rep'), orgId: null }, db)).url);
    await expect(readImageAsset(onlyB, user(orgB, 'rep'), db)).resolves.toMatchObject({ mime: 'image/png' });
    await expect(readImageAsset(onlyB, user(orgB, 'owner'), db)).resolves.toMatchObject({
      mime: 'image/png',
    });
    await expectHidden(onlyB, user(orgA, 'rep'));

    // A person in two organizations has one photo, shown in both.
    const inBoth = idOf(
      (await saveImageAsset(pngFile(), { userId: user(orgB, 'both'), orgId: null }, db)).url,
    );
    await expect(readImageAsset(inBoth, user(orgA, 'rep'), db)).resolves.toMatchObject({ mime: 'image/png' });
    await expect(readImageAsset(inBoth, user(orgB, 'rep'), db)).resolves.toMatchObject({ mime: 'image/png' });
  });

  it('treats a deactivated member as gone: no logo, and no photo shared only through that org', async () => {
    const { and } = await import('drizzle-orm');
    const logo = idOf(
      (await saveImageAsset(pngFile(), { userId: user(orgB, 'owner'), orgId: orgB.orgId }, db)).url,
    );
    const photoOfB = idOf(
      (await saveImageAsset(pngFile(), { userId: user(orgB, 'rep'), orgId: null }, db)).url,
    );
    const photoOfA = idOf(
      (await saveImageAsset(pngFile(), { userId: user(orgA, 'rep'), orgId: null }, db)).url,
    );
    // org A's owner and rep were in org B and have been deactivated there.
    const formerIds = [user(orgA, 'owner'), user(orgA, 'rep')];
    for (const userId of formerIds)
      await db
        .insert(schema.member)
        .values({ organizationId: orgB.orgId, userId, role: 'deactivated:member', createdAt: new Date() });
    try {
      await expectHidden(logo, user(orgA, 'owner'));
      await expectHidden(photoOfB, user(orgA, 'owner'));
      await expectHidden(photoOfA, user(orgB, 'owner'));
      // Still seen through the org they share for real.
      await expect(readImageAsset(photoOfA, user(orgA, 'owner'), db)).resolves.toMatchObject({
        mime: 'image/png',
      });
    } finally {
      for (const userId of formerIds)
        await db
          .delete(schema.member)
          .where(and(eq(schema.member.organizationId, orgB.orgId), eq(schema.member.userId, userId)));
    }
  });

  it("does not open another org's asset to someone who points their own photo or logo at it", async () => {
    const logo = await saveImageAsset(pngFile(), { userId: user(orgB, 'owner'), orgId: orgB.orgId }, db);
    // Better Auth's own update-user and organization/update endpoints take any string.
    await db
      .update(schema.user)
      .set({ image: logo.url })
      .where(eq(schema.user.id, user(orgA, 'rep')));
    await db
      .update(schema.organization)
      .set({ logo: logo.url })
      .where(eq(schema.organization.id, orgA.orgId));

    await expectHidden(idOf(logo.url), user(orgA, 'rep'));
    await expectHidden(idOf(logo.url), user(orgA, 'owner'));
  });

  it('keeps logos and photos uploaded before the migration visible to the same people', async () => {
    const legacyLogo = `${crypto.randomUUID()}.png`;
    const legacyPhoto = `${crypto.randomUUID()}.png`;
    const shared = `${crypto.randomUUID()}.png`;
    for (const id of [legacyLogo, legacyPhoto, shared]) stored.set(`assets/${id}`, PNG);
    await db
      .update(schema.organization)
      .set({ logo: `/api/v1/assets/${legacyLogo}` })
      .where(eq(schema.organization.id, orgB.orgId));
    await db
      .update(schema.user)
      .set({ image: `/api/v1/assets/${legacyPhoto}` })
      .where(eq(schema.user.id, user(orgB, 'owner')));
    // One link used by two people: whose it is cannot be told, so it stays hidden.
    await db
      .update(schema.user)
      .set({ image: `/api/v1/assets/${shared}` })
      .where(eq(schema.user.id, user(orgB, 'rep')));
    await db
      .update(schema.user)
      .set({ image: `/api/v1/assets/${shared}` })
      .where(eq(schema.user.id, user(orgA, 'owner')));

    const migration = await readFile(path.resolve(process.cwd(), 'drizzle/0010_asset_owners.sql'), 'utf8');
    // The migration file as it ships, run twice (it must be safe to run again).
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      for (let run = 0; run < 2; run += 1) {
        for (const statement of migration.split('--> statement-breakpoint')) await client.query(statement);
      }
    } finally {
      await client.end();
    }

    await expect(readImageAsset(legacyLogo, user(orgB, 'rep'), db)).resolves.toMatchObject({
      mime: 'image/png',
    });
    await expectHidden(legacyLogo, user(orgA, 'rep'));
    await expect(readImageAsset(legacyPhoto, user(orgB, 'rep'), db)).resolves.toMatchObject({
      mime: 'image/png',
    });
    await expectHidden(legacyPhoto, user(orgA, 'rep'));
    await expectHidden(shared, user(orgB, 'rep'));
    await expectHidden(shared, user(orgA, 'owner'));
  });
});
