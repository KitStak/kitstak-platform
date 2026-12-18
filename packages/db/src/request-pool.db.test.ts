import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { expect, it } from 'vitest';
import {
  bindOrg,
  requestOrg,
  runRequest,
  scopePool,
  runAsActor,
  runForOrg,
  scopedMail,
} from './request-pool';

const url = process.env.TENANT_TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname))
  throw new Error('Disposable local database required');
const one = 'fa24a0ef-b222-4504-a2b1-aa1b44de187a';
const two = 'bc06f461-819a-4157-8aac-b28a36955e38';

it.skipIf(!url).each(['crm', 'projects'])(
  'isolates %s request transactions on one recycled connection',
  async (app) => {
    const role = 'kitstak_' + app;
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try {
      const client = await pool.connect();
      try {
        await client.query('SET SESSION AUTHORIZATION ' + role);
      } finally {
        client.release();
      }
      const db = drizzle(scopePool(pool, 'postgres://' + role + '@localhost/test', requestOrg));
      const inspect = sql`select session_user, current_user, nullif(current_setting('core.org_id', true),'') as core,
      nullif(current_setting('pm.org_id', true),'') as pm, nullif(current_setting('crm.org_id', true),'') as crm`;
      const run = runRequest(async (org: string) => {
        expect((await db.execute(inspect)).rows[0]).toMatchObject({
          session_user: role,
          current_user: 'kitstak_auth',
          core: null,
        });
        const actor = sql`select nullif(current_setting('core.actor_id',true),'') as id`;
        await runAsActor(org, async () => {
          expect((await db.execute(actor)).rows[0]?.id).toBe(org);
        });
        expect((await db.execute(actor)).rows[0]?.id).toBeNull();
        bindOrg(org);
        const expected = { session_user: role, current_user: role, core: org, pm: org, crm: org };
        expect((await db.execute(inspect)).rows[0]).toEqual(expected);
        await db.transaction(async (tx) => {
          expect((await tx.execute(inspect)).rows[0]).toEqual(expected);
          await expect(
            tx.transaction(async (nested) => {
              expect((await nested.execute(inspect)).rows[0]).toEqual(expected);
              throw new Error('rollback');
            }),
          ).rejects.toThrow('rollback');
          expect((await tx.execute(inspect)).rows[0]).toEqual(expected);
        });
      });
      await Promise.all([run(one), run(two)]);
      expect((await drizzle(pool).execute(inspect)).rows[0]).toEqual({
        session_user: role,
        current_user: role,
        core: null,
        pm: null,
        crm: null,
      });
    } finally {
      await pool.end();
    }
  },
);

it('rejects workspace changes and isolates concurrent request state', async () => {
  const check = runRequest(async (org: string) => {
    expect(requestOrg()).toBeUndefined();
    bindOrg(org);
    await Promise.resolve();
    expect(requestOrg()).toBe(org);
    expect(() => bindOrg(org === one ? two : one)).toThrow('Unexpected workspace');
  });
  await Promise.all([check(one), check(two)]);
  expect(requestOrg()).toBeUndefined();
});

it.skipIf(!url).each(['crm', 'projects'])(
  'resolves a %s form then sees and edits only its own workspace',
  async (app) => {
    const role = 'kitstak_' + app;
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    const setup = new pg.Client({ connectionString: url });
    await setup.connect();
    const orgs = [crypto.randomUUID(), crypto.randomUUID()];
    const tokens = [crypto.randomUUID(), crypto.randomUUID()];
    try {
      for (const [index, org] of orgs.entries()) {
        await setup.query(
          "insert into core.organization(id,name,slug,created_at) values ($1,'Form test',$2,now())",
          [org, 'form-' + org],
        );
        if (app === 'crm') {
          await setup.query(
            `with workspace as (insert into crm.workspaces(org_id,name,position) values ($1,'workspace','a0') returning id),
        board as (insert into crm.boards(org_id,workspace_id,name,position) select $1,id,'board','a0' from workspace returning id)
        insert into crm.views(org_id,board_id,name,position,type,config)
          select $1,id,'public','a0','form',jsonb_build_object('form',jsonb_build_object('token',$2::text,'published',true)) from board`,
            [org, tokens[index]],
          );
        } else {
          await setup.query(
            `with project as (insert into pm.projects(org_id,key,name,position) values ($1,'FORM','project','a0') returning id)
        insert into pm.forms(org_id,project_id,name,public_token) select $1,id,'public',$2 from project`,
            [org, tokens[index]],
          );
        }
      }
      const client = await pool.connect();
      try {
        await client.query('SET SESSION AUTHORIZATION ' + role);
      } finally {
        client.release();
      }
      const db = drizzle(scopePool(pool, 'postgres://' + role + '@localhost/test', requestOrg));
      const lookup = app === 'crm' ? sql`core.crm_form_org` : sql`core.pm_form_org`;
      const table = app === 'crm' ? sql`crm.views` : sql`pm.forms`;
      const check = runRequest(async (index: number) => {
        const token = tokens[index];
        const org = orgs[index]!;
        expect((await db.execute(sql`select ${lookup}('') as org`)).rows[0]?.org).toBeNull();
        expect((await db.execute(sql`select ${lookup}(${token}) as org`)).rows[0]?.org).toBe(org);
        bindOrg(org);
        expect((await db.execute(sql`select org_id from ${table}`)).rows).toEqual([{ org_id: org }]);
        expect(
          (
            await db.execute(
              sql`update ${table} set name='edited' where org_id in (${orgs[0]},${orgs[1]}) returning org_id`,
            )
          ).rows,
        ).toEqual([{ org_id: org }]);
      });
      await Promise.all([check(0), check(1)]);
    } finally {
      await pool.end();
      try {
        await setup.query('delete from core.organization where id=any($1::uuid[])', [orgs]);
      } finally {
        await setup.end();
      }
    }
  },
);

it('keeps one request scope per scheduler job and restores the caller', async () => {
  await runForOrg(one, async () => {
    const seen: (string | undefined)[] = [];
    const summary = await scopedMail(
      'postgres://kitstak_crm@localhost/test',
      async () => [two, one],
      async () => {
        seen.push(requestOrg());
        return { sent: 1, failed: 0, handled: 1 };
      },
    );
    expect(seen).toEqual([two, one]);
    expect(summary).toMatchObject({ sent: 2, failed: 0, handled: 2 });
    expect(requestOrg()).toBe(one);
  });
  expect(requestOrg()).toBeUndefined();
});

it.skipIf(!url)('authenticates a native CRM token only through its workspace and CRM service', async () => {
  const setup = new pg.Client({ connectionString: url });
  await setup.connect();
  const org = crypto.randomUUID(),
    user = crypto.randomUUID(),
    digest = crypto.randomUUID();
  try {
    await setup.query(
      "insert into core.organization(id,name,slug,created_at) values ($1,'CRM test',$2,now())",
      [org, org],
    );
    await setup.query('insert into core."user"(id,name,email,email_verified) values ($1,$2,$3,true)', [
      user,
      'Member',
      user + '@example.test',
    ]);
    await setup.query(
      "insert into core.member(organization_id,user_id,role,created_at) values ($1,$2,'owner',now())",
      [org, user],
    );
    await setup.query(
      "insert into crm.api_tokens(org_id,user_id,name,token_hash,token_prefix) values ($1,$2,'Test',$3,'test')",
      [org, user, digest],
    );
    for (const app of ['projects', 'crm']) {
      const pool = new pg.Pool({ connectionString: url, max: 1 });
      try {
        await pool.query('SET SESSION AUTHORIZATION kitstak_' + app);
        const db = drizzle(scopePool(pool, 'postgres://kitstak_' + app + '@localhost/test', requestOrg));
        const lookup = async (value: string) =>
          (await db.execute(sql`select core.crm_token_org(${value}) as org`)).rows[0]?.org;
        expect(await lookup('')).toBeNull();
        if (app !== 'crm') {
          expect(await lookup(digest)).toBeNull();
          continue;
        }
        expect(await lookup(digest)).toBe(org);
        await runForOrg(org, async () => {
          expect(
            (
              await db.execute(
                sql`select t.org_id from crm.api_tokens t join core."user" u on u.id=t.user_id where t.token_hash=${digest}`,
              )
            ).rows,
          ).toEqual([{ org_id: org }]);
          await db.execute(
            sql`insert into crm.audit_log(org_id,actor_id,action) values (${org},${user},'api_token.authenticated')`,
          );
        });
        await setup.query('update crm.api_tokens set revoked_at=now() where token_hash=$1', [digest]);
        expect(await lookup(digest)).toBeNull();
      } finally {
        await pool.end();
      }
    }
  } finally {
    await setup.query('delete from core.organization where id=$1', [org]);
    await setup.query('delete from core."user" where id=$1', [user]);
    await setup.end();
  }
});

it.skipIf(!url || url !== process.env.DATABASE_URL)(
  'distinguishes bounded refusals and dry runs from invalid service or organization',
  async () => {
    const { createTestOrg } = await import('./programs/test-support');
    const { createApiToken } = await import('./api-tokens');
    const org = await createTestOrg('refusal-limit');
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try {
      const { record } = await createApiToken(org.db, {
        orgId: org.orgId,
        userId: org.userId,
        name: 'Refusals',
        scopes: ['crm:write'],
        days: 7,
      });
      await pool.query('SET SESSION AUTHORIZATION kitstak_crm');
      const db = drizzle(scopePool(pool, 'postgres://kitstak_crm@localhost/test', requestOrg));
      const log = async (app = 'crm', workspace = org.orgId) =>
        (
          await db.execute(
            sql`select id from core.audit_token(${record.id},${workspace},${app},'unknown',false,false,'FORBIDDEN','{}')`,
          )
        ).rows;
      for (let i = 0; i < 6; i++) expect(await log()).toEqual([{ id: expect.any(String) }]);
      expect(await log()).toEqual([{ id: null }]);
      const accepted = async (dry: boolean) =>
        (
          await db.execute(
            sql`select id from core.audit_token(${record.id},${org.orgId},'crm','update',${dry},true,null,'{}')`,
          )
        ).rows;
      for (let i = 0; i < 12; i++) expect(await accepted(true)).toEqual([{ id: expect.any(String) }]);
      expect(await accepted(true)).toEqual([{ id: null }]);
      expect(await accepted(false)).toEqual([{ id: expect.any(String) }]);
      expect(await log('projects')).toEqual([]);
      expect(await log('crm', crypto.randomUUID())).toEqual([]);
    } finally {
      await pool.end();
      await org.destroy();
    }
  },
);

it.skipIf(!url).each(['portal', 'crm', 'projects', 'crew', 'pulse', 'ledger', 'wms'])(
  'checks active tenant markers on the recycled %s service connection',
  async (app) => {
    const role = 'kitstak_' + app;
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    const setup = new pg.Client({ connectionString: url });
    const orgs = [crypto.randomUUID(), crypto.randomUUID()];
    await setup.connect();
    try {
      for (const id of orgs) {
        await setup.query(
          "insert into core.organization(id,name,slug,created_at) values ($1,'Scoped markers',$2,now())",
          [id, 'scope-' + id],
        );
        await setup.query(
          "insert into core.role_cutover(org_id,app) values ($1,'core'),($1,'wms') on conflict do nothing",
          [id],
        );
      }
      const client = await pool.connect();
      try {
        await client.query('SET SESSION AUTHORIZATION ' + role);
      } finally {
        client.release();
      }
      const db = drizzle(scopePool(pool, 'postgres://' + role + '@localhost/test', requestOrg));
      for (const id of orgs) {
        const other = orgs.find((x) => x !== id)!;
        await runForOrg(id, async () => {
          const query = sql`select current_user as actor, current_setting('core.org_id') as scope,
            core.role_enabled(${id}::uuid,'core') as own,
            core.role_enabled(${id}::uuid,'wms') as warehouse,
            core.role_enabled(${other}::uuid,'core') as foreign_marker`;
          const expected = { actor: role, scope: id, own: true, warehouse: true, foreign_marker: false };
          expect((await db.execute(query)).rows).toEqual([expected]);
          await db.transaction(async (tx) => {
            expect((await tx.execute(query)).rows).toEqual([expected]);
          });
        });
        const after =
          await db.execute(sql`select current_user as actor, nullif(current_setting('core.org_id',true),'') as scope,
          has_function_privilege(current_user,'core.role_enabled(uuid,text)','execute') as allowed`);
        expect(after.rows).toEqual([{ actor: 'kitstak_auth', scope: null, allowed: false }]);
      }
    } finally {
      await pool.end();
      try {
        await setup.query('delete from core.organization where id=any($1::uuid[])', [orgs]);
      } finally {
        await setup.end();
      }
    }
  },
  30000,
);
