import { createHmac, randomUUID } from 'node:crypto';
import { createPgDb, createPgPool } from '@kitstak/db/client-pg';
import { authMemberScope, requestActor, runAsActor } from '@kitstak/db/request-actor';
import { requestOrg, runForOrg, scopePool } from '@kitstak/db/request-pool';
import * as schema from '@kitstak/db/schema';
import { expect, it } from 'vitest';
import { createAuth } from './create-auth';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw Error('Disposable local DB required');
const origin = 'http://localhost:3300';
const secret = 'local-organization-test-only-' + randomUUID();

it.skipIf(!url).each(['portal', 'crm', 'projects', 'crew', 'ledger', 'pulse', 'wms'])(
  '%s scopes workspace discovery and switching to the signed session, including direct calls',
  async (app) => {
    const setup = createPgPool(url!);
    const pool = createPgPool(url!, { max: 1, idleTimeoutMillis: 0, maxLifetimeSeconds: null });
    const owner = randomUUID(),
      other = randomUUID(),
      a = randomUUID(),
      b = randomUUID(),
      foreign = randomUUID();
    try {
      for (const org of [a, b, foreign]) {
        await setup.query(
          'insert into core.organization(id,name,slug,created_at) values ($1, $2, $2, now())',
          [org, org],
        );
      }
      async function login(userId: string, org: string) {
        const token = randomUUID();
        await setup.query('insert into core."user"(id,name,email,email_verified) values ($1,$2,$3,true)', [
          userId,
          'Member',
          userId + '@example.test',
        ]);
        await setup.query(
          "insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,'owner',now())",
          [org, userId],
        );
        await setup.query(
          "insert into core.session(token,user_id,expires_at,created_at,updated_at,active_organization_id) values($1,$2,now()+interval '1 day',now(),now(),$3)",
          [token, userId, org],
        );
        const signature = createHmac('sha256', secret).update(token).digest('base64');
        return new Headers({
          origin,
          cookie: 'kitstak.session_token=' + encodeURIComponent(token + '.' + signature),
          'content-type': 'application/json',
        });
      }
      const headers = await login(owner, a);
      const outsider = await login(other, foreign);
      await setup.query(
        "insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,'owner',now())",
        [b, owner],
      );
      await pool.query('SET SESSION AUTHORIZATION kitstak_' + app);
      const db = createPgDb(scopePool(pool, 'postgres://kitstak_' + app + '@localhost/test', requestOrg));
      const auth = createAuth({ db, schema, secret, baseURL: origin, trustedOrigins: [origin] });
      const get = (path: string, h = headers) =>
        auth.handler(new Request(origin + '/api/auth/organization/' + path, { headers: h }));
      const organizations = async (h: Headers) => {
        const response = await get('list', h);
        expect(response.status).toBe(200);
        return ((await response.json()) as { id: string }[]).map((o) => o.id).sort();
      };
      expect(await Promise.all([organizations(headers), organizations(outsider)])).toEqual([
        [a, b].sort(),
        [foreign],
      ]);
      expect((await get('list', new Headers({ 'x-user-id': owner }))).status).toBe(401);
      expect((await get('get-full-organization?organizationId=' + a)).status).toBe(200);
      expect((await get('get-full-organization?organizationId=' + foreign)).status).toBe(403);
      expect((await get('get-full-organization?organizationSlug=' + b)).status).toBe(200);
      await expect(
        auth.api.setActiveOrganization({ headers, body: { organizationId: b } }),
      ).resolves.toMatchObject({ id: b });
      if (app === 'portal') {
        await expect(
          auth.api.updateOrganization({
            headers,
            body: { organizationId: foreign, data: { name: 'Refused' } },
          }),
        ).rejects.toMatchObject({ status: 'FORBIDDEN' });
        await expect(
          auth.api.updateOrganization({ headers, body: { organizationId: b, data: { name: 'Verified' } } }),
        ).resolves.toMatchObject({ name: 'Verified' });
        await runForOrg(b, () =>
          runAsActor(owner, async () => {
            await expect(
              auth.api.setActiveOrganization({ headers, body: { organizationId: a } }),
            ).resolves.toMatchObject({ id: a });
            await expect(
              auth.api.setActiveOrganization({ headers, body: { organizationId: b } }),
            ).resolves.toMatchObject({ id: b });
            expect(requestOrg()).toBe(b);
          }),
        );
      }
      const switchTo = (organizationId: string) =>
        auth.handler(
          new Request(origin + '/api/auth/organization/set-active', {
            headers,
            method: 'POST',
            body: JSON.stringify({ organizationId }),
          }),
        );
      expect((await switchTo(foreign)).status).toBe(403);
      expect((await auth.api.getSession({ headers }))?.session.activeOrganizationId).toBe(b);
      expect((await switchTo(a)).status).toBe(200);
      expect((await auth.api.getSession({ headers }))?.session.activeOrganizationId).toBe(a);
      await setup.query(
        "update core.member set role='deactivated:owner' where user_id=$1 and organization_id=$2",
        [owner, b],
      );
      expect((await switchTo(b)).status).toBe(403);
      expect(await organizations(headers)).toEqual([a]);
      await setup.query('delete from core.session where user_id=$1', [owner]);
      expect((await get('list')).status).toBe(401);
      expect(requestActor()).toBeUndefined();
      expect(authMemberScope()).toBeUndefined();
    } finally {
      await pool.end();
      await setup.query('delete from core.organization where id=any($1::uuid[])', [[a, b, foreign]]);
      await setup.query('delete from core."user" where id=any($1::uuid[])', [[owner, other]]);
      await setup.end();
    }
  },
  60000,
);
