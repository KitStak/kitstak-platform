/**
 * Pricing 2026-12: a person a WMS admin adds gets the free `warehouse` org role ("Warehouse only"),
 * not `member`. They sign in to the WMS and Crew and use no CRM or Projects seat. A person who
 * already holds owner, admin, member or viewer is never moved down.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { member } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

let current: SeededDb | undefined;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current!.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

const { orgRoleHoldsOwner } = await import('@/server/auth/user-type-guard');
const { isWarehouseOrgMember, orgRoleForWmsUser, upsertCoreIdentity } =
  await import('@/server/auth/credentials');
const { orgIdForDb } = await import('@/server/tenancy/registry');

describe('orgRoleForWmsUser (pure)', () => {
  it('gives a new person warehouse only', () => {
    expect(orgRoleForWmsUser(null)).toBe('warehouse');
  });

  it('never changes owner, admin, member or viewer', () => {
    for (const role of [
      'owner',
      'admin',
      'member',
      'viewer',
      'admin,billing',
      'member,warehouse',
      'viewer,billing',
    ]) {
      expect(orgRoleForWmsUser(role)).toBeNull();
    }
  });

  it('keeps warehouse as it is', () => {
    expect(orgRoleForWmsUser('warehouse')).toBeNull();
    expect(orgRoleForWmsUser('warehouse,billing')).toBeNull();
  });

  it('puts warehouse in front of free roles and keeps billing', () => {
    expect(orgRoleForWmsUser('billing')).toBe('warehouse,billing');
    expect(orgRoleForWmsUser('guest')).toBe('warehouse,guest');
    expect(orgRoleForWmsUser('billing,warehouse')).toBe('warehouse,billing');
  });

  it('keeps suspended members unchanged during WMS profile edits', () => {
    expect(orgRoleForWmsUser('deactivated:member')).toBeNull();
    expect(orgRoleForWmsUser('deactivated:admin,billing')).toBeNull();
    expect(orgRoleForWmsUser('owner, DeAcTiVaTeD:member')).toBeNull();
  });
});

describe('upsertCoreIdentity writes the warehouse org role', () => {
  afterEach(async () => {
    await current?.close();
    current = undefined;
  });

  async function orgRoleOf(db: SeededDb['db'], userId: string): Promise<string | undefined> {
    const orgId = await orgIdForDb(db);
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, orgId!), eq(member.userId, userId)))
      .limit(1);
    return row?.role;
  }

  async function upsert(db: SeededDb['db'], userId: string, legacyRole: 'admin' | 'operator' | 'viewer') {
    await upsertCoreIdentity(db, {
      userId,
      email: `${userId.slice(0, 8)}@warehouse.example`,
      name: 'Wade Picker',
      legacyRole,
      userType: 'Operation',
      isApiUser: false,
      allClients: true,
    });
  }

  it('T-08 a secondary mixed-case suspension blocks owner rights and survives WMS profile updates', async () => {
    current = await seededDb();
    const { db } = current;
    const orgId = (await orgIdForDb(db))!;
    const id = randomUUID();
    await upsert(db, id, 'operator');
    const role = 'owner,  DeAcTiVaTeD:member';
    await db
      .update(member)
      .set({ role })
      .where(and(eq(member.organizationId, orgId), eq(member.userId, id)));
    expect(orgRoleHoldsOwner(role)).toBe(false);
    expect(await isWarehouseOrgMember(db, id)).toBe(false);
    try {
      for (const apps of ['core,ledger', 'wms', '']) {
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', apps);
        await upsert(db, id, 'admin');
        expect(await orgRoleOf(db, id)).toBe(role);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a new WMS user of any WMS role is warehouse only in the org', async () => {
    current = await seededDb();
    for (const legacyRole of ['admin', 'operator', 'viewer'] as const) {
      const id = randomUUID();
      await upsert(current.db, id, legacyRole);
      expect(await orgRoleOf(current.db, id)).toBe('warehouse');
    }
  });

  it('a member, viewer or admin keeps their org role when the WMS saves them', async () => {
    current = await seededDb();
    const orgId = (await orgIdForDb(current.db))!;
    for (const role of ['member', 'viewer', 'admin', 'owner,billing']) {
      const id = randomUUID();
      await upsert(current.db, id, 'operator');
      await current.db
        .update(member)
        .set({ role })
        .where(and(eq(member.organizationId, orgId), eq(member.userId, id)));
      await upsert(current.db, id, 'admin');
      expect(await orgRoleOf(current.db, id)).toBe(role);
    }
  });

  it('a billing manager the WMS adds becomes warehouse,billing and keeps billing', async () => {
    current = await seededDb();
    const orgId = (await orgIdForDb(current.db))!;
    const id = randomUUID();
    await upsert(current.db, id, 'operator');
    await current.db
      .update(member)
      .set({ role: 'billing' })
      .where(and(eq(member.organizationId, orgId), eq(member.userId, id)));
    await upsert(current.db, id, 'operator');
    expect(await orgRoleOf(current.db, id)).toBe('warehouse,billing');
  });
});
