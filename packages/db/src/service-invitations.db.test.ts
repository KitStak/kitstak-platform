import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { it, expect } from 'vitest';
import { pendingInvitations } from './pending-invitations';
import { requestActor } from './request-pool';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw new Error('Disposable local database required');

async function fixture(
  test: (data: {
    db: pg.Client;
    org: string;
    other: string;
    actor: string;
    person: string;
    token: string;
    denied: (statement: string, values?: string[]) => Promise<void>;
  }) => Promise<void>,
) {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const org = randomUUID(),
    other = randomUUID(),
    actor = randomUUID(),
    person = randomUUID(),
    token = randomUUID();
  try {
    await db.query('begin');
    await db.query(
      "insert into core.organization(id,name,slug,created_at) values ($1,'Local',$3,now()),($2,'Foreign',$4,now())",
      [org, other, 'local-' + org, 'foreign-' + other],
    );
    await db.query(
      `insert into core."user"(id,name,email,email_verified) values ($1,'Inviter',$3,true),($2,'Recipient',$4,true)`,
      [actor, person, actor + '@example.invalid', person + '@example.invalid'],
    );
    await db.query(
      "insert into core.member(organization_id,user_id,role,created_at) values ($1,$3,'owner',now()),($2,$3,'owner',now())",
      [org, other, actor],
    );
    await db.query(
      "insert into core.session(user_id,token,expires_at,updated_at) values ($1,$2,now()+interval '1 day',now())",
      [person, token],
    );
    async function denied(statement: string, values: string[] = []) {
      await db.query('savepoint denial');
      await expect(db.query(statement, values)).rejects.toMatchObject({ code: '42501' });
      await db.query('rollback to denial');
    }
    await test({ db, org, other, actor, person, token, denied });
  } finally {
    await db.query('rollback');
    await db.end();
  }
}

it.skipIf(!url).each(['crew', 'pulse', 'ledger'])(
  'checks live mailbox ownership before %s invitation discovery',
  async (app) => {
    await fixture(async ({ db, org, actor, person, token }) => {
      const invite = randomUUID();
      const email = person + '@example.invalid';
      await db.query(
        `insert into core.invitation(id,organization_id,email,status,expires_at,inviter_id) values
   ($1,$2,upper($3),'pending',now()+interval '1 day',$4),
   (gen_random_uuid(),$2,$3,'pending',now()-interval '1 day',$4),
   (gen_random_uuid(),$2,$3,'canceled',now()+interval '1 day',$4),
   (gen_random_uuid(),$2,'other@example.invalid','pending',now()+interval '1 day',$4)`,
        [invite, org, email, actor],
      );
      const role = 'kitstak_' + app;
      await db.query('set local session authorization ' + role);
      await db.query('set local role kitstak_auth');
      const read = (id: string, secret: string) =>
        pendingInvitations(
          {
            execute: async (statement) => {
              // Simulate the pool initialization on this rollback-only fixture connection.
              await db.query("select set_config('core.actor_id',$1,true)", [requestActor()]);
              return drizzle(db).execute(statement);
            },
          },
          'postgres://' + role + '@localhost/test',
          { user: { id, emailVerified: true }, session: { token: secret } },
        );
      expect(await read(person, token)).toEqual([{ id: invite, orgName: 'Local', inviterName: 'Inviter' }]);
      expect(await read(actor, token)).toEqual([]);
      expect(await read(person, randomUUID())).toEqual([]);
      await db.query('update core.session set expires_at=now() where token=$1', [token]);
      expect(await read(person, token)).toEqual([]);
      expect(requestActor()).toBeUndefined();
    });
  },
);

it.skipIf(!url).each(['crm', 'wms', 'portal'])(
  'limits %s invitation proofs, delivery and counters to one workspace',
  async (app) => {
    await fixture(async ({ db, org, other, actor, person, denied }) => {
      const invite = randomUUID(),
        email = person + '@example.invalid';
      await db.query('set local session authorization kitstak_' + app);
      await db.query("select set_config('core.org_id',$1,true)", [org]);
      const count =
        'insert into core.rate_limit(key,count,last_request) values ($1,1,1) on conflict(key) do update set count=core.rate_limit.count+1 returning count';
      const key = 'billing:invite-day:' + org;
      await db.query(count, [key]);
      expect(Number((await db.query(count, [key])).rows[0].count)).toBe(2);
      await denied(count, ['billing:invite-day:' + other]);
      const proof =
        "insert into core.verification(identifier,value,expires_at) values ($1,$2::jsonb::text,now()+interval '1 day')";
      const identifier = 'invite-grant:' + invite;
      await denied(proof, [identifier, JSON.stringify([other, actor, email, 'member', null])]);
      await denied(proof, [identifier, JSON.stringify([org, person, email, 'member', null])]);
      await db.query(proof, [identifier, JSON.stringify([org, actor, email, 'member', null])]);
      // A mark for the same UUID with a different recipient cannot become a readable grant.
      await db.query(proof, [
        identifier,
        JSON.stringify([org, actor, 'other@example.invalid', 'member', null]),
      ]);
      const issue =
        "insert into core.invitation(id,organization_id,email,status,expires_at,inviter_id) values ($1,$2,$3,'pending',now()+interval '1 day',$4)";
      await denied(issue, [invite, other, email, actor]);
      await db.query(issue, [invite, org, email, actor]);
      const send =
        "insert into core.billing_emails(org_id,to_email,template,dedupe_key) values($1,$2,'invitation',$3)";
      await denied(send, [other, email, 'invite:' + invite]);
      await db.query(send, [org, email, 'invite:' + invite]);
      expect(
        (
          await db.query('update core.billing_emails set attempts=1 where dedupe_key=$1', [
            'invite:' + invite,
          ])
        ).rowCount,
      ).toBe(1);
      expect(
        (await db.query("update core.invitation set status='canceled' where id=$1", [invite])).rowCount,
      ).toBe(1);
      if (app === 'portal') {
        const read = 'select value from core.verification where identifier=$1';
        expect((await db.query(read, [identifier])).rowCount).toBe(1);
        await db.query("select set_config('core.org_id',$1,true)", [other]);
        expect((await db.query(read, [identifier])).rowCount).toBe(0);
      } else {
        await denied('select value from core.verification');
      }
    });
  },
);

it.skipIf(!url)('permits scoped CRM team administration and trigger cleanup only', async () => {
  await fixture(async ({ db, org, other, actor, person, denied }) => {
    await db.query(
      "insert into core.member(organization_id,user_id,role,created_at) values($1,$2,'member',now())",
      [org, person],
    );
    await db.query('set local session authorization kitstak_crm');
    await db.query("select set_config('core.org_id',$1,true)", [org]);
    expect((await db.query("update core.organization set metadata='{}'")).rowCount).toBe(1);
    const create =
      "insert into core.team(name,organization_id,created_at) values ('Invitations',$1,now()) returning id";
    await denied(create, [other]);
    const team = (await db.query(create, [org])).rows[0].id;
    await db.query('insert into core.team_member(team_id,user_id) values ($1,$2)', [team, actor]);
    expect((await db.query('update core.team set member_count=1 where id=$1', [team])).rowCount).toBe(1);
    expect((await db.query('delete from core.team_member where team_id=$1', [team])).rowCount).toBe(1);
    expect((await db.query('delete from core.team where id=$1', [team])).rowCount).toBe(1);
    expect(
      (await db.query("update core.member set role='viewer' where organization_id=$1", [other])).rowCount,
    ).toBe(0);
    expect((await db.query('delete from core.member_roles')).rowCount).toBe(0);
    expect(
      (await db.query("update core.member set role='deactivated:member' where user_id=$1", [person]))
        .rowCount,
    ).toBe(1);
    expect((await db.query('delete from core.member where user_id=$1', [person])).rowCount).toBe(1);
  });
});

it.skipIf(!url)('limits warehouse provisioning and protects shared credentials', async () => {
  await fixture(async ({ db, org, other, actor, person, denied }) => {
    await db.query("insert into core.wms_tenants(org_id,schema_name,status) values($1,$2,'active')", [
      org,
      'wms_' + org.replaceAll('-', ''),
    ]);
    await db.query('set local session authorization kitstak_wms');
    const shared = async (id: string) =>
      (await db.query('select core.wms_identity_shared($1) as shared', [id])).rows[0].shared;
    expect(await shared(person)).toBe(true);
    await db.query("select set_config('core.org_id',$1,true)", [org]);
    expect(await shared(actor)).toBe(true);
    const add =
      "insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,'member',now())";
    await denied(add, [org, person]);
    const warehouse = add.replace("'member'", "'warehouse'");
    await denied(warehouse, [other, person]);
    await db.query(warehouse, [org, person]);
    await denied("update core.member set role='warehouse,billing' where user_id=$1", [person]);
    await denied("update core.member set role='owner' where user_id=$1", [person]);
    expect(await shared(person)).toBe(false);
    expect(
      (await db.query("update core.member set role='warehouse' where user_id=$1", [person])).rowCount,
    ).toBe(1);
    expect(
      (await db.query('select id,user_id,created_at,expires_at from core.session where user_id=$1', [person]))
        .rowCount,
    ).toBe(1);
    await denied('select token from core.session');
    const create = "insert into core.roles(org_id,app,label) values($1,$2,'Local WMS') returning id";
    await denied(create, [other, 'wms']);
    await denied(create, [org, 'crm']);
    const role = (await db.query(create, [org, 'wms'])).rows[0].id;
    expect((await db.query('select app from core.roles where id=$1 for share', [role])).rowCount).toBe(1);
    await denied('update core.roles set updated_at=now() where id=$1', [role]);
    await db.query("insert into core.role_permissions(role_id,permission) values ($1,'wms.inventory.read')", [
      role,
    ]);
    await db.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'wms',$3)", [
      org,
      person,
      role,
    ]);
  });
});

it.skipIf(!url)(
  'revokes only the blocked identity’s tokens across workspaces without exposing tokens to WMS auth',
  async () => {
    await fixture(async ({ db, org, other, actor, person, denied }) => {
      await db.query(
        "insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,'member',now())",
        [org, person],
      );
      for (const [workspace, userId] of [
        [org, actor],
        [other, actor],
        [org, person],
      ]) {
        await db.query(
          `insert into core.api_tokens(org_id,user_id,name,token_hash,token_prefix,scopes,expires_at)
    values($1,$2,'Disposable',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text),'test',array['crm:read'],now()+interval '1 day')`,
          [workspace, userId],
        );
      }
      await db.query('set local session authorization kitstak_wms');
      await db.query("select set_config('core.org_id',$1,true)", [org]);
      await db.query('set local role kitstak_auth');
      await denied('select token_hash from core.api_tokens');
      await denied('update core.api_tokens set revoked_at=now()');
      const block =
        "insert into core.sign_in_blocks(user_id,reason,blocked_by) values ($1,'deactivated',$2) on conflict(user_id) do nothing";
      expect((await db.query(block, [actor, person])).rowCount).toBe(1);
      expect((await db.query(block, [actor, person])).rowCount).toBe(0);
      await db.query('delete from core.sign_in_blocks where user_id=$1', [actor]);
      await db.query('reset role');
      await db.query('reset session authorization');
      expect(
        (
          await db.query('select org_id from core.api_tokens where user_id=$1 and revoked_at is not null', [
            actor,
          ])
        ).rows
          .map((r) => r.org_id)
          .sort(),
      ).toEqual([org, other].sort());
      expect(
        (await db.query('select id from core.api_tokens where user_id=$1 and revoked_at is null', [person]))
          .rowCount,
      ).toBe(1);
    });
  },
);

it.skipIf(!url)('invalidates the billing stamp when CRM removes a billing manager', async () => {
  await fixture(async ({ db, org, person, denied }) => {
    await db.query(
      "insert into core.member(organization_id,user_id,role,created_at) values($1,$2,'member',now())",
      [org, person],
    );
    await db.query('insert into core.billing_managers(org_id,user_id) values($1,$2)', [org, person]);
    await db.query('set local session authorization kitstak_crm');
    await db.query("select set_config('core.org_id',$1,true)", [org]);
    const version = async () =>
      Number(
        (await db.query('select version from core.billing_stamps where org_id=$1', [org])).rows[0].version,
      );
    const before = await version();
    expect((await db.query('delete from core.member where user_id=$1', [person])).rowCount).toBe(1);
    expect(
      (await db.query('select user_id from core.billing_managers where user_id=$1', [person])).rowCount,
    ).toBe(0);
    expect(await version()).toBe(before + 1);
    expect((await db.query('update core.billing_stamps set version=0')).rowCount).toBe(0);
    await denied('insert into core.billing_stamps(org_id,version,updated_at) values($1,1,now())', [org]);
  });
});
