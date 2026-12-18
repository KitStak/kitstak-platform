import { sql } from 'drizzle-orm';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import type { AppDb } from '@/server/api/db';
import { dbGet, dbRun, withWriteTx } from '@/server/db/sql';
import { firstWarehouseSchema, seedStarterWarehouse } from '@/server/tenancy/starter-seed';
import { installWarehousePolicies } from './provision-guarded';
import { cloneWmsSchema } from '@/server/tenancy/clone-schema';
import { wmsSchemaNameForOrg } from '@kitstak/db/wms-tenants';

interface Job {
  id: string;
  generation: number;
}
type Event = 'claimed' | 'reclaimed' | 'exhausted' | 'cancelled' | 'failed' | 'done';
type Work = (owner: AppDb, tenant: (name: string) => Promise<AppDb>) => Promise<'done' | 'superseded'>;
export type Atomic = (work: Work) => ReturnType<Work>;

async function audit(db: AppDb, job: Job, event: Event) {
  await dbRun(
    db,
    sql`INSERT INTO wms_setup.events(job,generation,event) VALUES (${job.id}::uuid,${job.generation},${event})`,
  );
}

export async function claim(db: AppDb) {
  return db.transaction(async (tx) => {
    const row = await dbGet<Job>(
      tx,
      sql`SELECT id,generation FROM wms_setup.jobs
 WHERE state='queued' OR (state='running' AND touched_at < clock_timestamp()-interval '5 minutes')
 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!row) return 'idle' as const;
    if (row.generation >= 3) {
      await dbRun(
        tx,
        sql`UPDATE wms_setup.jobs SET state='failed',warehouse=NULL,touched_at=clock_timestamp() WHERE id=${row.id}::uuid`,
      );
      await audit(tx, row, 'exhausted');
      return 'exhausted' as const;
    }
    const next = { id: row.id, generation: row.generation + 1 };
    await dbRun(
      tx,
      sql`UPDATE wms_setup.jobs SET state='running',generation=${next.generation},touched_at=clock_timestamp() WHERE id=${row.id}::uuid`,
    );
    await audit(tx, next, row.generation ? 'reclaimed' : 'claimed');
    return next;
  });
}

/** Cancellation stops an unstarted or abandoned claim. A locked active operation is never interrupted. */
export async function cancel(db: AppDb, id: string) {
  return db.transaction(async (tx) => {
    const job = await dbGet<Job>(
      tx,
      sql`SELECT id,generation FROM wms_setup.jobs
 WHERE id=${id}::uuid AND state IN ('queued','running') FOR UPDATE NOWAIT`,
    );
    if (!job) return false;
    await dbRun(
      tx,
      sql`UPDATE wms_setup.jobs SET state='cancelled',warehouse=NULL,touched_at=clock_timestamp() WHERE id=${id}::uuid`,
    );
    await audit(tx, job, 'cancelled');
    return true;
  });
}

/** Claim commits separately. The queue row stays locked until clone, seed, activation and receipt commit together. */
export async function executeClaim(db: AppDb, atomic: Atomic, job: Job) {
  try {
    return await atomic(async (owner, tenant) => {
      const row = await dbGet<{ actor: string; org_id: string; warehouse: unknown }>(
        owner,
        sql`SELECT actor,org_id,warehouse FROM wms_setup.jobs
 WHERE id=${job.id}::uuid AND generation=${job.generation} AND state='running' FOR UPDATE`,
      );
      if (!row) return 'superseded';
      if (offlineEntitlements()) throw new Error('Billing enforcement required');
      const input = {
        userId: row.actor,
        orgId: row.org_id,
        warehouse: firstWarehouseSchema.strict().parse(row.warehouse),
      };
      const caller = await dbGet<{
        org: string;
        person: string;
        organization_name: string;
        display_name: string;
        mailbox: string;
      }>(owner, sql`SELECT * FROM wms_setup.provision(${job.id}::uuid,${job.generation}::int,'check')`);
      if (caller?.org !== row.org_id || caller.person !== row.actor) throw Error('No matching request');
      const schemaName = wmsSchemaNameForOrg(row.org_id);
      await cloneWmsSchema(owner, schemaName, true);
      await installWarehousePolicies(owner, schemaName);
      const result = await withWriteTx(await tenant(schemaName), async (tx) => {
        const target = await dbGet<{ ok: boolean }>(
          tx,
          sql`SELECT current_schema()=${schemaName}
          AND current_user=session_user AND nspowner=current_user::regrole AS ok
          FROM pg_namespace WHERE nspname=${schemaName}`,
        );
        if (!target?.ok) throw Error('Warehouse owner required');
        return seedStarterWarehouse(tx, {
          orgId: row.org_id,
          orgName: caller.organization_name,
          schemaName,
          admin: { userId: row.actor, email: caller.mailbox, name: caller.display_name },
          warehouse: input.warehouse,
          queueJob: job,
        });
      });
      const active = await dbGet<{ org: string; person: string }>(
        owner,
        sql`SELECT org,person FROM wms_setup.provision(${job.id}::uuid,${job.generation}::int,'activate')`,
      );
      if (active?.org !== row.org_id || active.person !== row.actor)
        throw Error('Missing warehouse activation');
      const receipt = await dbGet(
        owner,
        sql`UPDATE wms_setup.jobs SET state='done',warehouse=NULL,warehouse_code=${result.warehouseCode},touched_at=clock_timestamp()
 WHERE id=${job.id}::uuid AND generation=${job.generation} AND state='running' RETURNING id`,
      );
      if (!receipt) throw new Error('Lost warehouse attempt');
      await audit(owner, job, 'done');
      return 'done';
    });
  } catch {
    // A lost commit acknowledgement cannot overwrite a committed success or a newer claim.
    return db.transaction(async (tx) => {
      const failed = await dbGet(
        tx,
        sql`UPDATE wms_setup.jobs SET state='failed',warehouse=NULL,touched_at=clock_timestamp()
 WHERE id=${job.id}::uuid AND generation=${job.generation} AND state='running' RETURNING id`,
      );
      if (!failed) return 'superseded' as const;
      await audit(tx, job, 'failed');
      return 'failed' as const;
    });
  }
}
export async function runOne(db: AppDb, atomic: Atomic) {
  const job = await claim(db);
  return typeof job === 'string' ? job : executeClaim(db, atomic, job);
}
