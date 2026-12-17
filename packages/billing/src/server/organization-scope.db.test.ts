import { createHmac, randomUUID } from 'node:crypto';
import { createAuth } from '@kitstak/auth';
import * as schema from '@kitstak/db/schema';
import { runAsActor } from '@kitstak/db/request-actor';
import { requestOrg, runForOrg, scopePool } from '@kitstak/db/request-pool';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { addPerson, createTestOrg, removeTestOrg, TEST_PORTAL_URL } from '../testing/db';
import { enforceRateLimit, enforceSpacedLimit } from './rate-limit';
import { billingOrganizationOptions } from './auth-hooks';
import type { BillingDb } from './db';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw Error('Disposable local DB required');
it.skipIf(!url).each(['', 'core'])(
  'restricted Portal invitation and cancellation with Core apps "%s"',
  async (apps) => {
    const setup = new pg.Pool({ connectionString: url });
    const pool = new pg.Pool({ connectionString: url, max: 1, idleTimeoutMillis: 0 });
    const org = await createTestOrg(setup);
    const { orgId, owner } = org;
    const joining = await addPerson(setup, null, 'member');
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', apps);
      if (apps)
        await setup.query(
          "insert into core.member_roles(org_id,user_id,app,template) values($1,$2,'core','core.owner')",
          [orgId, owner.id],
        );
      const secret = 'local-invite-only-' + randomUUID();
      async function signedIn(userId: string, active: string | null) {
        const token = randomUUID();
        await setup.query(
          "insert into core.session(token,user_id,expires_at,created_at,updated_at,active_organization_id) values($1,$2,now()+interval '1 day',now(),now(),$3)",
          [token, userId, active],
        );
        const signature = createHmac('sha256', secret).update(token).digest('base64');
        return new Headers({
          origin: TEST_PORTAL_URL,
          cookie: 'kitstak.session_token=' + encodeURIComponent(token + '.' + signature),
          'content-type': 'application/json',
        });
      }
      const headers = await signedIn(owner.id, orgId);
      await pool.query('SET SESSION AUTHORIZATION kitstak_portal');
      const db = drizzle(scopePool(pool, 'postgres://kitstak_portal@localhost/test', requestOrg), { schema });
      const sent = vi.fn(async () => undefined);
      const organization = billingOrganizationOptions({
        db: db as unknown as BillingDb,
        portalUrl: TEST_PORTAL_URL,
        allowAll: () => false,
        inviteSecret: secret,
      });
      const auth = createAuth({
        db,
        schema,
        secret,
        baseURL: TEST_PORTAL_URL,
        trustedOrigins: [TEST_PORTAL_URL],
        organization: { ...organization, sendInvitationEmail: sent },
      });
      async function invite(email: string) {
        const response = await auth.handler(
          new Request(TEST_PORTAL_URL + '/api/auth/organization/invite-member', {
            headers,
            method: 'POST',
            body: JSON.stringify({ organizationId: orgId, role: 'member', email }),
          }),
        );
        expect(response.status).toBe(200);
        const { id: invitationId } = (await response.json()) as { id: string };
        return invitationId;
      }
      const invitationId = await invite(randomUUID() + '@example.test');
      expect(sent).toHaveBeenCalledTimes(1);
      expect(
        (await setup.query('select status from core.invitation where id=$1', [invitationId])).rows,
      ).toEqual([{ status: 'pending' }]);
      await runForOrg(orgId, () =>
        runAsActor(owner.id, async () => {
          await auth.api.cancelInvitation({ headers, body: { invitationId } });
        }),
      );
      expect(
        (await setup.query('select status from core.invitation where id=$1', [invitationId])).rows,
      ).toEqual([{ status: 'canceled' }]);
      const accepted = await invite(joining.email);
      const invitedHeaders = await signedIn(joining.id, null);
      await runForOrg(orgId, () =>
        runAsActor(joining.id, async () => {
          await auth.api.acceptInvitation({ headers: invitedHeaders, body: { invitationId: accepted } });
        }),
      );
      expect((await setup.query('select status from core.invitation where id=$1', [accepted])).rows).toEqual([
        { status: 'accepted' },
      ]);
      expect(sent).toHaveBeenCalledTimes(2);
      await runForOrg(orgId, async () => {
        const counterDb = db as unknown as BillingDb;
        const limit = { key: 'portal:' + orgId, windowSeconds: 60, max: 1 };
        expect(await enforceRateLimit(counterDb, limit)).toBe(true);
        expect(await enforceRateLimit(counterDb, limit)).toBe(false);
        const spaced = { key: 'spaced:' + orgId, gaps: [0, 60], quietSeconds: 120 };
        expect((await enforceSpacedLimit(counterDb, spaced)).allowed).toBe(true);
        expect((await enforceSpacedLimit(counterDb, spaced)).allowed).toBe(false);
        expect(requestOrg()).toBe(orgId);
      });
    } finally {
      vi.unstubAllEnvs();
      await pool.end();
      await setup.query(
        "delete from core.verification where identifier in (select 'invite-grant:'||id::text from core.invitation where organization_id=$1)",
        [orgId],
      );
      await removeTestOrg(setup, org, [joining.id]);
      await setup.end();
    }
  },
  60000,
);
