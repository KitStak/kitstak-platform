import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { it, expect } from 'vitest';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Local tests only');
it.skipIf(!url)(
  'limits pre-workspace Portal mail, exact invitation and identity work discovery',
  async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const org = randomUUID(),
      actor = randomUUID(),
      invite = randomUUID(),
      key = 'code:verify_email:' + randomUUID();
    try {
      await client.query('begin');
      await client.query(
        "insert into core.organization(id,name,slug,created_at) values ($1,'Portal test',$2,now())",
        [org, 'portal-' + org],
      );
      await client.query(
        `insert into core."user"(id,name,email,created_at,updated_at) values($1,'Inviter',$2,now(),now())`,
        [actor, actor + '@example.invalid'],
      );
      await client.query(
        `insert into core.invitation(id,organization_id,email,status,expires_at,inviter_id,created_at) values ($1,$2,'invite@example.invalid','pending',now()+interval '1 day',$3,now())`,
        [invite, org, actor],
      );
      await client.query('set local session authorization kitstak_portal');
      await client.query('set local role kitstak_auth');
      expect((await client.query('select * from core.identity_workspaces()')).rowCount).toBeGreaterThan(0);
      expect((await client.query('select id from core.invitation where id=$1', [invite])).rowCount).toBe(0);
      expect(
        (await client.query('select * from core.portal_invite_lookup($1)', [invite])).rows[0]?.orgId,
      ).toBe(org);
      expect(
        (await client.query('select * from core.portal_invite_lookup($1)', [randomUUID()])).rowCount,
      ).toBe(0);
      await client.query("select set_config('core.auth_mail_key',$1,true)", [key]);
      await client.query(
        "insert into core.billing_emails(org_id,to_email,template,dedupe_key) values(null,'invite@example.invalid','verify_email',$1)",
        [key],
      );
      expect(
        (await client.query('update core.billing_emails set attempts=1 where dedupe_key=$1', [key])).rowCount,
      ).toBe(1);
      await client.query("select set_config('core.auth_mail_key','',true)");
      expect(
        (await client.query('select id from core.billing_emails where dedupe_key=$1', [key])).rowCount,
      ).toBe(0);
      await client.query('reset role');
      await client.query("select set_config('core.actor_id',$1,true),set_config('core.org_id',$2,true)", [
        actor,
        org,
      ]);
      expect((await client.query('select id from core.invitation where id=$1', [invite])).rowCount).toBe(1);
      expect((await client.query('select id from core."user" where id=$1', [actor])).rowCount).toBe(1);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  },
  60000,
);
