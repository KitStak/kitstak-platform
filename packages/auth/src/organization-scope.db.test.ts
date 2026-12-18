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

const apps = ['portal', 'crm', 'projects', 'crew', 'ledger', 'pulse', 'wms'] as const;
it.skipIf(!url).each(apps)(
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
      const auth = createAuth({
        auditSource: app,
        db,
        schema,
        secret,
        baseURL: origin,
        trustedOrigins: [origin],
      });
      // Exercise the actual email endpoint under the app's restricted login.
      const password = randomUUID() + '!Te5t';
      const hash = await (await auth.$context).password.hash(password);
      await setup.query(
        `insert into core.account(id,account_id,provider_id,user_id,password,created_at,updated_at)
         values (gen_random_uuid(),$1::text,'credential',$1::uuid,$2,now(),now())`,
        [other, hash],
      );
      const signIn = async (attempt: string) =>
        auth.handler(
          new Request(origin + '/api/auth/sign-in/email', {
            method: 'POST',
            headers: {
              origin,
              'content-type': 'application/json',
              'x-forwarded-for': `192.0.2.${1 + apps.indexOf(app)}`,
            },
            body: JSON.stringify({ email: other + '@example.test', password: attempt }),
          }),
        );
      expect((await signIn(randomUUID())).status).toBe(401);
      expect((await signIn(password)).status).toBe(200);
      const logins = await setup.query(
        `SELECT action, actor_id FROM core.audit_events WHERE entity_type='user' AND entity_id=$1 AND org_id=$2
         ORDER BY occurred_at`,
        [other, foreign],
      );
      expect(logins.rows).toEqual([
        { action: 'auth.sign_in', actor_id: other },
        { action: 'auth.sign_in_failed', actor_id: null },
        { action: 'auth.sign_in', actor_id: other },
      ]);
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
      const events = await setup.query(
        `SELECT action,org_id FROM core.audit_events
         WHERE source='core' AND entity_type='user' AND actor_id=$1 AND entity_id=$1
         ORDER BY occurred_at`,
        [owner],
      );
      const switched = (org_id: string) => ({ action: 'auth.organization_switched', org_id });
      expect(events.rows).toEqual([
        { action: 'auth.sign_in', org_id: a },
        switched(b),
        ...(app === 'portal' ? [switched(a), switched(b)] : []),
        switched(a),
      ]);
      // Only refusals for a verified workspace count. Foreign and suspended
      // targets above must never receive audit entries from the caller.
      const refusals = async () =>
        (
          await setup.query(
            "select org_id, source from core.audit_events where actor_id=$1 and action='auth.forbidden'",
            [owner],
          )
        ).rows;
      expect(await refusals()).toEqual([]);
      await setup.query("update core.member set role='viewer' where user_id=$1 and organization_id=$2", [
        owner,
        a,
      ]);
      const update = (data: object) =>
        auth.handler(
          new Request(origin + '/api/auth/organization/update', {
            headers,
            method: 'POST',
            body: JSON.stringify({ organizationId: a, data }),
          }),
        );
      expect((await update({ name: 'Refused' })).status).toBe(403);
      expect(await refusals()).toEqual([{ org_id: a, source: app }]);
      expect((await update({ metadata: {} })).status).toBe(403);
      await expect(
        auth.api.updateOrganization({ headers, body: { organizationId: a, data: { name: 'Refused' } } }),
      ).rejects.toMatchObject({ status: 'FORBIDDEN' });
      expect(await refusals()).toEqual(Array(3).fill({ org_id: a, source: app }));
      for (let i = 0; i < 4; i++) expect((await update({ name: 'Refused' })).status).toBe(403);
      expect(await refusals()).toEqual(Array(6).fill({ org_id: a, source: app }));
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
