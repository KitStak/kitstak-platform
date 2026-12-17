import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { buildTenantDb } from '@/server/db/tenant';
import { dbGet } from '@/server/db/sql';
import { identityStatement } from '@/server/auth/identity-store';
import {
  findCoreUserIdByEmail,
  identityManagedHere,
  upsertCoreIdentity,
  verifyCredentialPassword,
} from '@/server/auth/credentials';

// Disposable local rehearsal only. The whole fixture, including the credential, rolls back.
const url = process.env.WMS_IDENTITY_TEST_URL;
it.skipIf(!url)(
  'creates a warehouse identity and restores the restricted role across savepoints',
  async () => {
    if (!url) throw new Error('missing test URL');
    expect(new URL(url).username).toBe('kitstak_wms');
    expect(['localhost', '127.0.0.1']).toContain(new URL(url).hostname);
    vi.stubEnv('DATABASE_URL', url);
    const pool = postgres(url, { max: 1, prepare: false });
    try {
      const db = await buildTenantDb({ kind: 'postgres', client: pool, restricted: true }, 'wms');
      const id = randomUUID();
      const email = id + '@example.invalid';
      const rollback = new Error('rollback fixture');
      await expect(
        db.transaction(async (tx) => {
          const role = async () =>
            (await dbGet<{ name: string }>(tx, sql`SELECT current_user AS name`))?.name;
          expect(await role()).toBe('kitstak_wms');
          await expect(
            identityStatement(tx, async () => {
              expect(await role()).toBe('kitstak_auth');
              throw rollback;
            }),
          ).rejects.toBe(rollback);
          expect(await role()).toBe('kitstak_wms');
          expect(await identityManagedHere(tx, id)).toBe(true);
          const password = randomUUID();
          await upsertCoreIdentity(tx, {
            userId: id,
            email,
            name: 'Warehouse test',
            password,
            legacyRole: 'operator',
            userType: 'User',
            isApiUser: false,
            allClients: false,
          });
          expect(await role()).toBe('kitstak_wms');
          expect(await findCoreUserIdByEmail(tx, email)).toBe(id);
          expect(await verifyCredentialPassword(tx, id, password)).toBe(true);
          expect(await role()).toBe('kitstak_wms');
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(await findCoreUserIdByEmail(db, email)).toBeNull();
    } finally {
      await pool.end();
      vi.unstubAllEnvs();
    }
  },
  90000,
);
