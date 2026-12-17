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
