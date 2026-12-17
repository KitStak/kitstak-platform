import { randomUUID } from 'node:crypto';
import { feedSources, signalContracts, type SignalKind } from '@kitstak/contracts';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import {
  pendingProgramSignalTimes,
  importProgramSignals,
  publishSignal,
  deliverSignal,
  pendingSignalOrgs,
} from '../src';
vi.setConfig({ testTimeout: 60_000 });
const yes = async () => true;
const status = { title: 'Test', targetType: 'item', before: null, after: 'Done', url: null };
const cases = {
  'crm_record.status_changed.v1': status,
  'warehouse_record.status_changed.v1': status,
  'deal.won_wake.v1': { title: null },
  'task.created.v1': {
    source: 'ledger',
    targetType: 'invoice',
    targetId: '1',
    title: 'Task',
    after: null,
    url: null,
  },
  'work_order.changed.v1': { data: {} },
  'deal.stage_changed.v1': { data: {} },
  'project.time_logged.v1': { data: {} },
  'program.changed.v1': { data: {} },
  'ledger_document.changed.v1': { data: {} },
} satisfies Record<SignalKind, Record<string, unknown>>;
for (const kind of Object.keys(cases) as SignalKind[]) {
  const consumer = signalContracts[kind].consumers[0];
  it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
    kind + ' gates, retries, validates, and deduplicates receipts',
    async () => {
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const org = randomUUID(),
        entity = randomUUID(),
        handle = vi.fn(async () => {});
      try {
        await drizzle(pool).transaction(async (tx) => {
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Signals',${org},now())`,
          );
          expect(await publishSignal(tx, org, kind, entity, cases[kind])).toBeNull();
          expect(
            (await tx.execute(sql`select id from core.event_outbox where org_id=${org} and kind=${kind}`))
              .rows,
          ).toHaveLength(0);
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('empty');
          await tx.execute(
            sql`insert into core.entitlements(id,org_id,module,status,source) values(${randomUUID()},${org},${consumer},'active','manual')`,
          );
          if (kind === 'ledger_document.changed.v1') {
            await tx.execute(sql`select set_config('ledger.org_id',${org},true)`);
            await tx.execute(sql`set local role ledger_app`);
          }
          if (kind === 'warehouse_record.status_changed.v1' || kind === 'work_order.changed.v1') {
            // D5 and OR-101. A WMS status note waits in Core during view-only access.
            await tx.execute(
              sql`update core.entitlements set status='past_due',current_period_end=null where org_id=${org}`,
            );
            const held = await publishSignal(tx, org, kind, entity, cases[kind]);
            expect(held).not.toBeNull();
            const deliver = vi.fn(async () => {});
            expect(await deliverSignal(tx, org, consumer, async () => false, deliver)).toBe('held');
            expect(deliver).not.toHaveBeenCalled();
            await tx.execute(sql`update core.entitlements set status='active' where org_id=${org}`);
            expect(await deliverSignal(tx, org, consumer, yes, deliver)).toBe('delivered');
            expect(deliver).toHaveBeenCalledOnce();
          }
          const id = await publishSignal(tx, org, kind, entity, cases[kind]);
          await tx.execute(sql`reset role`);
          expect(await pendingSignalOrgs(tx, consumer, null, 10000)).toContain(org);
          expect(await deliverSignal(tx, randomUUID(), consumer, yes, handle)).toBe('empty');
          expect(await deliverSignal(tx, org, consumer, async () => false, handle)).toBe('held');
          expect(
            await deliverSignal(tx, org, consumer, yes, async (inner) => {
              await inner.execute(sql`update core.organization set name='bad' where id=${org}`);
              throw Error('retry');
            }),
          ).toBe('retry');
          expect(
            (await tx.execute(sql`select name from core.organization where id=${org}`)).rows[0]?.name,
          ).toBe('Signals');
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('empty');
          const programTimes = async (orgId: string) =>
            (await tx.execute(pendingProgramSignalTimes(orgId))).rows;
          expect(await programTimes(org)).toHaveLength(kind === 'program.changed.v1' ? 1 : 0);
          expect(await programTimes(randomUUID())).toHaveLength(0);
          await tx.execute(sql`update core.event_deliveries set available_at=now() where event_id=${id}`);
          if (consumer === 'pulse') {
            await publishSignal(tx, org, kind, entity, cases[kind]);
            await tx.execute(sql`select set_config('pulse.org_id',${org},true)`);
            await tx.execute(sql`set local role pulse_app`);
          }
          if (consumer === 'pulse')
            expect(await programTimes(org)).toHaveLength(kind === 'program.changed.v1' ? 2 : 0);
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('delivered');
          expect(await programTimes(org)).toHaveLength(0);
          await tx.execute(sql`reset role`);
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('empty');
          if (kind === 'program.changed.v1') {
            await publishSignal(tx, org, kind, entity, cases[kind]);
            await expect(
              importProgramSignals(tx, org, async () => {
                throw new Error('failed import');
              }),
            ).rejects.toThrow('failed import');
            expect(await pendingSignalOrgs(tx, consumer, null, 10000)).toContain(org);
            await importProgramSignals(tx, org, async () => undefined);
            expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('empty');
          }
          await expect(publishSignal(tx, org, kind, entity, {})).rejects.toThrow();
          const corrupt = await publishSignal(tx, org, kind, entity, cases[kind]);
          await tx.execute(sql`update core.event_outbox set body='{}'::jsonb where id=${corrupt}`);
          await publishSignal(tx, org, kind, entity, cases[kind]);
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('parked');
          expect(handle).toHaveBeenCalledTimes(1);
          if (consumer === 'pulse')
            expect(await programTimes(org)).toHaveLength(kind === 'program.changed.v1' ? 2 : 0);
          expect(await deliverSignal(tx, org, consumer, yes, handle)).toBe('delivered');
          expect(await programTimes(org)).toHaveLength(kind === 'program.changed.v1' ? 1 : 0);
          expect(handle).toHaveBeenCalledTimes(2);
          await tx.execute(sql`delete from core.organization where id=${org}`);
        });
      } finally {
        await pool.end();
      }
    },
  );
}

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'discovers a workspace with only a pending warehouse recipe, without claiming it as a direct signal',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const org = randomUUID(),
      id = randomUUID();
    try {
      await drizzle(pool).transaction(async (tx) => {
        await tx.execute(
          sql`insert into core.organization(id,name,slug,created_at) values(${org},'Pending',${org},now())`,
        );
        for (const [table, route] of Object.entries<{ flows: readonly string[] }>(
          feedSources['wms_feed.invalidated.v1'].tables,
        )) {
          if (!route.flows.includes('10')) continue;
          await tx.execute(sql`insert into core.event_outbox(id,org_id,source,kind,entity_id,body)
          values(${id},${org},'wms','wms_feed.invalidated.v1',${org},${JSON.stringify({ payload: { table } })}::jsonb)`);
          await tx.execute(
            sql`insert into core.event_deliveries(org_id,event_id,consumer) values(${org},${id},'projects')`,
          );
          expect(await pendingSignalOrgs(tx, 'projects', null, 10000)).toContain(org);
          expect(await deliverSignal(tx, org, 'projects', yes, vi.fn())).toBe('empty');
          await tx.execute(sql`delete from core.event_outbox where id=${id}`);
        }
        await tx.execute(sql`delete from core.organization where id=${org}`);
      });
    } finally {
      await pool.end();
    }
  },
  30000,
);
