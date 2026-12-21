import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { localOperator } from '../../../scripts/local-warehouse-operator';
import { member, organization, user } from '@kitstak/db/schema';
import { wmsSchemaNameForOrg } from '@kitstak/db/wms-tenants';
import { ensurePlatformOrg } from '@/server/auth/credentials';
import { buildTenantDb } from '@/server/db/tenant';
import { provisionWarehouse } from '@/server/tenancy/provision';
import { provisionAsOwner, reviewedWarehouseBlock } from '../../../scripts/provision-guarded';
import { createTestDb } from '../../setup/test-db';
import { drizzle } from 'drizzle-orm/pglite';
import type { AppDb } from '@/server/api/db';
import { dispatchSetup, submitSetup, setupStatus } from '@/server/tenancy/warehouse-queue';
import { assertWarehouseAvailable } from '@/server/auth/plan';
import { cancel, claim, executeClaim, runOne, type Atomic } from '../../../scripts/warehouse-worker';

it.each(['local', 'worker'])(
  'requires separate provisioning and scopes warehouse reads only after activation (%s)',
  async (mode) => {
    const { db, pg } = await createTestDb();
    try {
      await ensurePlatformOrg(db);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,wms');
      const migration = (file: string) => readFileSync('../../packages/db/drizzle/' + file + '.sql', 'utf8');
      await pg.exec(migration('0022_core_roles'));
      await pg.exec(
        migration('0046_role_lifecycle').split('--> statement-breakpoint').slice(0, 2).join('\n'),
      );
      const guard = migration('0050_role_guard')
        .split('--> statement-breakpoint')
        .find((s) => s.includes('CREATE OR REPLACE FUNCTION core.role_enabled'));
      if (!guard) throw new Error('Expected Core role guard');
      await pg.exec(guard);
      await pg.exec(migration('0063_role_enabled_privileges'));
      const orgId = randomUUID();
      const userId = randomUUID();
      const schema = wmsSchemaNameForOrg(orgId);
      await db.insert(organization).values({ id: orgId, name: 'QA', slug: orgId, createdAt: new Date() });
      await db.insert(user).values({
        id: userId,
        name: 'QA',
        email: 'qa@example.invalid',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await db
        .insert(member)
        .values({ id: randomUUID(), organizationId: orgId, userId, role: 'owner', createdAt: new Date() });
      const input = warehouseInput(orgId, userId);
      await pg.exec(`
      CREATE ROLE kitstak_auth NOLOGIN;
      CREATE ROLE kitstak_scoped NOLOGIN;
      GRANT USAGE ON SCHEMA core TO kitstak_auth;
      GRANT SELECT (organization_id,user_id,role) ON core.member TO kitstak_auth;
      ALTER TABLE core.member ENABLE ROW LEVEL SECURITY;
      CREATE POLICY fixture_actor ON core.member FOR SELECT TO kitstak_auth
        USING (user_id=nullif(current_setting('core.actor_id',true),'')::uuid);
      CREATE ROLE kitstak_wms NOLOGIN IN ROLE kitstak_scoped;
      GRANT kitstak_auth TO kitstak_wms WITH INHERIT FALSE, SET TRUE;
      GRANT EXECUTE ON FUNCTION core.role_enabled(uuid,text) TO kitstak_scoped;
      CREATE ROLE kitstak_projects NOLOGIN;
      CREATE ROLE kitstak_ledger NOLOGIN;
      CREATE ROLE kitstak_pulse NOLOGIN;
      GRANT USAGE ON SCHEMA core TO kitstak_scoped;
      GRANT SELECT ON core.wms_tenants TO kitstak_scoped;
      ALTER TABLE core.wms_tenants ENABLE ROW LEVEL SECURITY;
      CREATE POLICY runtime_allow ON core.wms_tenants TO kitstak_scoped
        USING (org_id=nullif(current_setting('core.org_id',true),'')::uuid);
      CREATE POLICY runtime_limit ON core.wms_tenants AS RESTRICTIVE TO kitstak_scoped
        USING (org_id=nullif(current_setting('core.org_id',true),'')::uuid);
    `);
      const source = readFileSync('../../deploy/tenant-guards/wms.sql', 'utf8');
      expect(() => reviewedWarehouseBlock(source + '\n--changed', schema)).toThrow(
        'Warehouse policy source changed',
      );
      await pg.exec(
        source.slice(
          source.indexOf('CREATE OR REPLACE FUNCTION core.scope_warehouse'),
          source.indexOf('-- Scheduling discovers'),
        ),
      );
      const tenantDb = async (name: string) => {
        expect(name).toBe(schema);
        await pg.exec('SET ROLE kitstak_wms');
        try {
          await expect(pg.query('SELECT core.scope_warehouse($1)', [name])).rejects.toMatchObject({
            code: 'P0002',
          });
        } finally {
          await pg.exec('RESET ROLE');
        }
        return buildTenantDb({ kind: 'pglite', client: pg }, name);
      };
      await pg.exec('SET ROLE kitstak_wms');
      try {
        await expect(provisionWarehouse(db, { tenantDb }, input)).rejects.toMatchObject({ code: 'BUSY' });
        await expect(provisionAsOwner(db, tenantDb, input)).rejects.toMatchObject({ code: 'BUSY' });
      } finally {
        await pg.exec('RESET ROLE');
      }
      const { submit, processOne } = localOperator(pg);
      const body = { orgId, warehouse: input.warehouse };
      const session = { user: { id: userId } };
      await expect(submit(session, input)).rejects.toThrow();
      await expect(submit({ user: { id: randomUUID() } }, body)).rejects.toThrow('Setup denied');
      const request = () => submit(session, body);
      await expect(processOne(await request())).rejects.toThrow('Setup no longer eligible');
      await pg.query("INSERT INTO core.role_cutover(org_id,app) VALUES ($1,'core')", [orgId]);
      await expect(processOne(await request())).rejects.toThrow('Setup no longer eligible');
      await pg.query("INSERT INTO core.role_cutover(org_id,app) VALUES ($1,'wms')", [orgId]);
      await expect(processOne(await request())).rejects.toThrow('Core assignment required');
      await pg.query(
        "INSERT INTO core.member_roles(org_id,user_id,app,template,scopes) VALUES ($1,$2,'core','core.owner','{}')",
        [orgId, userId],
      );
      await expect(processOne(await request())).rejects.toMatchObject({ code: 'ENTITLEMENT_MISSING' });
      await pg.query(
        "INSERT INTO core.entitlements(org_id,module,status,source) VALUES ($1,'wms','active','manual')",
        [orgId],
      );
      const revoked = await request();
      await pg.query("UPDATE core.member SET role='member' WHERE user_id=$1", [userId]);
      await expect(processOne(revoked)).rejects.toThrow('Setup no longer eligible');
      await expect(request()).rejects.toThrow('Setup denied');
      await pg.query("UPDATE core.member SET role='owner' WHERE user_id=$1", [userId]);
      const suspended = await request();
      await pg.query("UPDATE core.member SET role='owner,deactivated:admin' WHERE user_id=$1", [userId]);
      await expect(request()).rejects.toThrow('Setup denied');
      await expect(processOne(suspended)).rejects.toThrow('Setup no longer eligible');
      await pg.query("UPDATE core.member SET role='owner' WHERE user_id=$1", [userId]);
      await pg.exec(`
      CREATE FUNCTION core.fixture_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.app='wms' THEN
          UPDATE core.entitlements SET status='canceled' WHERE org_id=NEW.org_id AND module='wms';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fixture_revoke AFTER INSERT ON core.member_roles
        FOR EACH ROW EXECUTE FUNCTION core.fixture_revoke();
    `);
      await expect(processOne(await request())).rejects.toThrow('Entitlement changed during setup');
      await pg.exec('DROP TRIGGER fixture_revoke ON core.member_roles; DROP FUNCTION core.fixture_revoke();');
      expect((await pg.query('SELECT FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
      expect((await pg.query('SELECT FROM core.wms_tenants WHERE org_id=$1', [orgId])).rows).toHaveLength(0);
      expect(
        (await pg.query('SELECT template FROM core.member_roles WHERE org_id=$1', [orgId])).rows,
      ).toEqual([{ template: 'core.owner' }]);
      expect((await pg.query('SELECT status FROM core.entitlements WHERE org_id=$1', [orgId])).rows).toEqual([
        { status: 'active' },
      ]);
      if (mode === 'local') {
        const ticket = await request();
        const result = await processOne(ticket);
        expect(result.schemaName).toBe(schema);
        await expect(processOne(ticket)).rejects.toThrow('Unknown or consumed request');
      } else {
        await pg.exec(`
          CREATE ROLE warehouse_provisioner LOGIN;
          CREATE ROLE warehouse_custodian NOLOGIN;
          GRANT warehouse_custodian TO postgres WITH INHERIT TRUE, SET TRUE;
          GRANT warehouse_provisioner TO postgres WITH INHERIT TRUE, SET FALSE;
          GRANT USAGE ON SCHEMA wms,core TO warehouse_provisioner;
          DO $$ BEGIN EXECUTE format('GRANT CREATE ON DATABASE %I TO warehouse_provisioner,warehouse_custodian',current_database()); END $$;
          CREATE TABLE IF NOT EXISTS wms.__tenant_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
          ALTER TABLE wms.__tenant_migrations ENABLE ROW LEVEL SECURITY;
          CREATE POLICY worker_ledger ON wms.__tenant_migrations FOR SELECT TO warehouse_provisioner USING(true);
          DO $$ DECLARE t record; BEGIN
            FOR t IN SELECT oid::regclass AS relation FROM pg_class WHERE relnamespace='wms'::regnamespace AND relkind IN ('r','p') LOOP
              EXECUTE format('GRANT SELECT ON %s TO warehouse_provisioner',t.relation);
            END LOOP; END $$;
          GRANT REFERENCES ON core."user",core.organization TO warehouse_provisioner;
        `);
        await pg.exec(migration('0061_audit_sources'));
        await pg.exec(readFileSync('scripts/warehouse-queue.sql', 'utf8'));
        expect(
          (
            await pg.query(`SELECT has_function_privilege('kitstak_auth','wms_setup.provision(uuid,integer,text)','EXECUTE')
              OR has_function_privilege('kitstak_wms','wms_setup.provision(uuid,integer,text)','EXECUTE')
              OR has_function_privilege('warehouse_provisioner','core.role_enabled(uuid,text)','EXECUTE')
              OR has_table_privilege('warehouse_provisioner','core.member_roles','INSERT,SELECT,UPDATE,DELETE') AS leaked`)
          ).rows,
        ).toEqual([{ leaked: false }]);
        await pg.exec(`
        CREATE TABLE IF NOT EXISTS core.invitation(id uuid);
        CREATE TABLE core.billing_subscriptions(org_id uuid PRIMARY KEY,status text,"interval" text,seats integer,warehouses integer,people integer,items jsonb);
        GRANT kitstak_auth TO kitstak_ledger WITH INHERIT FALSE, SET TRUE;
      `);
        await pg.query(
          `INSERT INTO core.billing_subscriptions VALUES ($1,'active','monthly',1,1,0,'[{"product":"wms"}]')`,
          [orgId],
        );
        await expect(assertWarehouseAvailable(db, orgId, 2)).rejects.toMatchObject({
          code: 'PLAN_WAREHOUSE_LIMIT',
        });
        const viaAuth = <T>(fn: (handle: AppDb) => Promise<T>, login = 'kitstak_wms') =>
          pg
            .transaction(async (tx) => {
              await tx.exec('SET LOCAL SESSION AUTHORIZATION ' + login + '; SET LOCAL ROLE kitstak_auth;');
              await tx.query("SELECT set_config('core.actor_id',$1,true)", [userId]);
              return fn(drizzle({ client: tx as never }) as unknown as AppDb);
            })
            .finally(async () => {
              await pg.exec('SET SESSION AUTHORIZATION postgres; SET ROLE postgres;');
              expect((await pg.query('SELECT current_user,session_user')).rows).toEqual([
                { current_user: 'postgres', session_user: 'postgres' },
              ]);
            });
        const send = () => viaAuth((handle) => submitSetup(handle, input));
        await expect(viaAuth((handle) => submitSetup(handle, input), 'kitstak_ledger')).rejects.toThrow();
        const cancelled = await send();
        await expect(send()).rejects.toMatchObject({ code: 'BUSY' });
        expect(await cancel(db, cancelled)).toBe(true);
        const transient = await send();
        const retry: Atomic = async () => {
          throw new Error('serialization failure', { cause: { code: '40001' } });
        };
        expect(await runOne(db, retry)).toBe('retry');
        expect(await runOne(db, retry)).toBe('retry');
        expect(await runOne(db, retry)).toBe('failed');
        expect(
          (
            await pg.query<{ event: string }>('SELECT event FROM wms_setup.events WHERE job=$1 ORDER BY at', [
              transient,
            ])
          ).rows.map((r) => r.event),
        ).toEqual(['claimed', 'retry', 'reclaimed', 'retry', 'reclaimed', 'exhausted']);
        const exhausted = await send();
        for (let generation = 1; generation <= 3; generation++) {
          expect(await claim(db)).toEqual({ id: exhausted, generation });
          await pg.query(
            "UPDATE wms_setup.jobs SET touched_at=clock_timestamp()-interval '6 minutes' WHERE id=$1",
            [exhausted],
          );
        }
        expect(await claim(db)).toBe('exhausted');
        const atomic: Atomic = (work) =>
          pg.transaction(async (tx) => {
            await tx.exec(
              'SET LOCAL SESSION AUTHORIZATION warehouse_provisioner; SET LOCAL ROLE warehouse_provisioner;',
            );
            const borrowed = {
              query: tx.query.bind(tx),
              exec: tx.exec.bind(tx),
              transaction: <T>(fn: (session: typeof tx) => Promise<T>) => fn(tx),
            };
            return work(drizzle({ client: borrowed as never }) as unknown as AppDb, (name) =>
              buildTenantDb({ kind: 'pglite', client: borrowed }, name),
            );
          });
        await send();
        await pg.query("UPDATE core.member SET role='member' WHERE user_id=$1", [userId]);
        expect(await runOne(db, atomic)).toBe('failed');
        await pg.query("UPDATE core.member SET role='owner' WHERE user_id=$1", [userId]);
        await send();
        await pg.query(
          "UPDATE core.member_roles SET scopes='{\"warehouse\":[]}' WHERE org_id=$1 AND app='core'",
          [orgId],
        );
        expect(await runOne(db, atomic)).toBe('failed');
        await pg.query("UPDATE core.member_roles SET scopes='{}' WHERE org_id=$1 AND app='core'", [orgId]);
        await send();
        await pg.query(
          "UPDATE core.entitlements SET status='trialing',current_period_end=now()-interval '1 day' WHERE org_id=$1",
          [orgId],
        );
        expect(await runOne(db, atomic)).toBe('failed');
        await pg.query(
          "UPDATE core.entitlements SET status='active',current_period_end=NULL WHERE org_id=$1",
          [orgId],
        );
        await send();
        await pg.query('UPDATE core.billing_subscriptions SET warehouses=0 WHERE org_id=$1', [orgId]);
        expect(await runOne(db, atomic)).toBe('failed');
        await pg.query('UPDATE core.billing_subscriptions SET warehouses=1 WHERE org_id=$1', [orgId]);
        await pg.exec(`CREATE FUNCTION wms_setup.reject_done() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.event='done' THEN RAISE EXCEPTION 'fixture'; END IF; RETURN NEW; END $$;
          CREATE TRIGGER reject_done BEFORE INSERT ON wms_setup.events FOR EACH ROW EXECUTE FUNCTION wms_setup.reject_done();`);
        await send();
        expect(await runOne(db, atomic)).toBe('failed');
        expect((await pg.query('SELECT FROM core.wms_tenants WHERE org_id=$1', [orgId])).rows).toHaveLength(
          0,
        );
        expect((await pg.query('SELECT FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
        expect(
          (await pg.query("SELECT FROM core.member_roles WHERE org_id=$1 AND app='wms'", [orgId])).rows,
        ).toHaveLength(0);
        await pg.exec('DROP TRIGGER reject_done ON wms_setup.events; DROP FUNCTION wms_setup.reject_done();');
        await pg.exec('ALTER TABLE core.wms_tenants DISABLE TRIGGER warehouse_audit');
        await send();
        expect(await runOne(db, atomic)).toBe('failed');
        expect((await pg.query('SELECT FROM pg_namespace WHERE nspname=$1', [schema])).rows).toHaveLength(0);
        await pg.exec('ALTER TABLE core.wms_tenants ENABLE TRIGGER warehouse_audit');
        const job = await send();
        const first = await claim(db);
        if (typeof first === 'string') throw Error('Expected claim');
        expect(await claim(db)).toBe('idle');
        await pg.query(
          "UPDATE wms_setup.jobs SET touched_at=clock_timestamp()-interval '6 minutes' WHERE id=$1",
          [job],
        );
        const second = await claim(db);
        if (typeof second === 'string') throw Error('Expected reclaim');
        expect(await executeClaim(db, atomic, first)).toBe('superseded');
        expect(await executeClaim(db, atomic, second)).toBe('done');
        expect(await executeClaim(db, atomic, second)).toBe('superseded');
        expect(await viaAuth((handle) => setupStatus(handle, userId, orgId, job))).toEqual({
          state: 'done',
          warehouse_code: 'QA1',
        });
        expect(
          (await pg.query('SELECT event FROM wms_setup.events WHERE job=$1 ORDER BY at', [job])).rows,
        ).toEqual([{ event: 'claimed' }, { event: 'reclaimed' }, { event: 'done' }]);
        expect((await pg.query('SELECT FROM wms_setup.jobs WHERE warehouse IS NOT NULL')).rows).toHaveLength(
          0,
        );
        await pg.exec(readFileSync('scripts/warehouse-stop-intake.sql', 'utf8'));
        await pg.exec(readFileSync('scripts/warehouse-suspend.sql', 'utf8'));
        await expect(send()).rejects.toThrow();
        expect(
          (
            await pg.query(
              `SELECT nspowner='warehouse_custodian'::regrole
          AND NOT has_schema_privilege('warehouse_provisioner',oid,'USAGE,CREATE')
          AND NOT has_any_column_privilege('warehouse_provisioner','"${schema}".warehouses','SELECT,INSERT,UPDATE')
          AND NOT has_any_column_privilege('warehouse_provisioner','wms_setup.events','INSERT')
          AS protected FROM pg_namespace WHERE nspname=$1`,
              [schema],
            )
          ).rows,
        ).toEqual([{ protected: true }]);
        const resume = readFileSync('scripts/warehouse-resume.sql', 'utf8');
        const suspended = async () => {
          const { rows } = await pg.query(`SELECT
              has_schema_privilege('kitstak_auth','wms_setup','USAGE') OR
              has_schema_privilege('warehouse_provisioner','wms_setup','USAGE') OR
              has_function_privilege('warehouse_provisioner','wms_setup.provision(uuid,integer,text)','EXECUTE')
              AS reopened`);
          expect(rows).toEqual([{ reopened: false }]);
        };
        await suspended();
        for (const [change, restore] of [
          [
            'GRANT UPDATE(actor) ON wms_setup.jobs TO warehouse_provisioner',
            'REVOKE UPDATE(actor) ON wms_setup.jobs FROM warehouse_provisioner',
          ],
          [
            'GRANT UPDATE(state) ON wms_setup.jobs TO warehouse_provisioner WITH GRANT OPTION',
            'REVOKE GRANT OPTION FOR UPDATE(state) ON wms_setup.jobs FROM warehouse_provisioner',
          ],
          [
            'REVOKE UPDATE(warehouse) ON wms_setup.jobs FROM warehouse_provisioner',
            'GRANT UPDATE(warehouse) ON wms_setup.jobs TO warehouse_provisioner',
          ],
          [
            'GRANT SELECT(actor) ON wms_setup.jobs TO kitstak_auth',
            'REVOKE SELECT(actor) ON wms_setup.jobs FROM kitstak_auth',
          ],
        ] as const) {
          await pg.exec(change);
          await expect(pg.exec(resume)).rejects.toThrow('Expected original suspended and drained queue');
          await pg.exec('ROLLBACK');
          await suspended();
          await pg.exec(restore);
        }
        await pg.exec(readFileSync('scripts/warehouse-resume.sql', 'utf8'));
        expect(await viaAuth((handle) => setupStatus(handle, userId, orgId, job))).toEqual({
          state: 'done',
          warehouse_code: 'QA1',
        });
        await pg.exec(readFileSync('scripts/warehouse-stop-intake.sql', 'utf8'));
        await pg.exec(readFileSync('scripts/warehouse-suspend.sql', 'utf8'));
        await pg.exec('ALTER TABLE wms_setup.jobs DISABLE ROW LEVEL SECURITY');
        await expect(pg.exec(readFileSync('scripts/warehouse-resume.sql', 'utf8'))).rejects.toThrow();
        await pg.exec('ROLLBACK; ALTER TABLE wms_setup.jobs ENABLE ROW LEVEL SECURITY;');
        await expect(send()).rejects.toThrow();
      }
      expect(
        (
          await pg.query(
            "SELECT template,granted_by FROM core.member_roles WHERE org_id=$1 AND user_id=$2 AND app='wms'",
            [orgId, userId],
          )
        ).rows,
      ).toEqual([{ template: 'wms.admin', granted_by: userId }]);
      await pg.exec('SET ROLE kitstak_wms');
      await pg.transaction(async (tx) => {
        const rows = async () => (await tx.query(`SELECT id FROM "${schema}".warehouses`)).rows;
        expect(await rows()).toHaveLength(0);
        await tx.query('SELECT core.scope_warehouse($1)', [schema]);
        expect(
          (await tx.query('SELECT count(*)::int AS n FROM core.wms_tenants WHERE org_id=$1', [orgId])).rows,
        ).toEqual([{ n: 1 }]);
        expect(await rows()).toEqual([{ id: expect.any(String) }]);
        expect((await tx.query("SELECT core.role_enabled($1,'wms') AS enabled", [orgId])).rows).toEqual([
          { enabled: true },
        ]);
        await tx.query("SELECT set_config('core.org_id',$1,true)", [randomUUID()]);
        expect(await rows()).toHaveLength(0);
        expect((await tx.query("SELECT core.role_enabled($1,'wms') AS enabled", [orgId])).rows).toEqual([
          { enabled: false },
        ]);
      });
    } finally {
      vi.unstubAllEnvs();
      await pg.close();
    }
  },
  240_000,
);

function warehouseInput(orgId: string, userId: string) {
  return {
    orgId,
    userId,
    warehouse: {
      name: 'QA Main',
      code: 'QA1',
      addressLine: '100 Dock St',
      city: 'Dallas',
      state: 'TX',
      postalCode: '75201',
      country: 'United States',
      contactName: 'Owner',
      contactPhone: '214-555-0100',
      timezone: 'America/Chicago',
    },
  };
}

function setupQueue(...states: Array<string | null>) {
  const execute = vi.fn().mockResolvedValueOnce([{ id: randomUUID() }]);
  for (const state of states) {
    execute.mockResolvedValueOnce(
      state === null ? [] : [{ state, warehouse_code: state === 'done' ? 'QA1' : null }],
    );
  }
  execute.mockResolvedValue([{ state: 'running', warehouse_code: null }]);
  const db = { execute } as unknown as AppDb;
  return { execute, start: () => dispatchSetup(db, warehouseInput(randomUUID(), randomUUID())) };
}

it('returns a warehouse only after the worker confirms completion', async () => {
  vi.useFakeTimers();
  try {
    const queue = setupQueue('queued', 'running', 'done');
    const result = queue.start();
    await vi.advanceTimersByTimeAsync(4500);
    await expect(result).resolves.toEqual({ warehouseCode: 'QA1' });
    expect(queue.execute).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['failed', 'cancelled', null])(
  'rejects a terminal or missing setup job (%s) without a second submission',
  async (state) => {
    vi.useFakeTimers();
    try {
      const queue = setupQueue(state);
      const rejected = expect(queue.start()).rejects.toMatchObject({ code: 'INVALID_STATE' });
      await vi.advanceTimersByTimeAsync(1500);
      await rejected;
      expect(queue.execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it('stops polling a pending warehouse after 120 seconds and leaves it with the worker', async () => {
  vi.useFakeTimers();
  try {
    const queue = setupQueue();
    const rejected = expect(queue.start()).rejects.toMatchObject({
      code: 'BUSY',
      message: expect.stringContaining('still pending'),
    });
    await vi.advanceTimersByTimeAsync(119999);
    expect(queue.execute).toHaveBeenCalledTimes(80);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(queue.execute).toHaveBeenCalledTimes(81);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
