/**
 * `production.completed.v1` (EVT-06, decision D7) against the live database: logging output
 * writes one event in that transaction for the destinations the workspace has, with the day as
 * it now stands. A build linked to a warehouse work order publishes nothing, and neither does a
 * workspace without a destination. Throwaway org, program clock fixed at 2026-11-25.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '../_shared';

const ready = await databaseReady([
  'pm.projects',
  'pm.builds',
  'pm.build_output',
  'core.event_outbox',
  'core.record_links',
]);

interface Sent {
  consumer: string;
  entity_id: string;
  body: { actorId: string | null; entityVersion: number; payload: Record<string, unknown> };
}

describe.skipIf(!ready)('programs: logged output publishes production.completed.v1', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let programs: typeof import('./index');
  let programId = '';
  let builds: { id: string; variant: string }[] = [];

  const DAY = '2026-11-25';

  const sent = () =>
    org.query<Sent>(
      `select d.consumer, e.entity_id, e.body
         from core.event_outbox e join core.event_deliveries d on (e.org_id,e.id)=(d.org_id,d.event_id)
        where e.org_id=$1 and e.kind='production.completed.v1' order by e.sequence_no, d.consumer`,
      [org.orgId],
    );
  const entitle = (app: string) =>
    org.query(
      `insert into core.entitlements(org_id,module,status,source) values ($1,$2,'active','manual') on conflict do nothing`,
      [org.orgId, app],
    );

  beforeAll(async () => {
    programs = await import('./index');
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('programs-production-events');
    owner = await org.member('owner', 'Maya Owner');
    await org.query(
      `insert into pm.org_calendar (org_id, timezone, working_days, holidays) values ($1, 'America/Chicago', '{1,2,3,4,5}', '[]'::jsonb)`,
      [org.orgId],
    );
    const { createFixtureProgram } = await import('./fixture');
    await createFixtureProgram(owner, { key: 'PEVT', startDate: DAY });
    programId = (
      await org.query<{ id: string }>(`select id from pm.projects where org_id = $1 and key = 'PEVT'`, [
        org.orgId,
      ])
    )[0]!.id;
    builds = await org.query<{ id: string; variant: string }>(
      `select b.task_id::text as id, b.variant_id::text as variant from pm.builds b join pm.tasks t on t.id = b.task_id
        where b.program_id = $1 and b.variant_id is not null order by b.build_date, t.number limit 2`,
      [programId],
    );
    expect(builds).toHaveLength(2);
  }, 60_000);
  afterAll(async () => {
    programs?.resetProgramClock();
    await org?.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await org?.destroy();
  });
  beforeEach(async () => {
    await org.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await org.query(`delete from core.entitlements where org_id = $1 and module in ('pulse','ledger')`, [
      org.orgId,
    ]);
  });

  it('publishes nothing while the workspace has no destination, and the output still saves', async () => {
    await programs.logOutput(owner, 'PEVT', {
      date: DAY,
      entries: [{ buildId: builds[0]!.id, mode: 'add', qty: '10' }],
    });
    expect(await sent()).toEqual([]);
  });

  it('one event per write, for Pulse only, with the day as it now stands', async () => {
    for (const app of ['pulse', 'ledger']) await entitle(app);
    const build = builds[0]!;
    await programs.logOutput(owner, 'PEVT', {
      date: DAY,
      entries: [{ buildId: build.id, mode: 'add', qty: '5' }],
    });
    let events = await sent();
    // Ledger bills a program by period and stores nothing per output, so it has no live route.
    expect(events.map((e) => e.consumer)).toEqual(['pulse']);
    expect(events[0]!.entity_id).toBe(build.id);
    expect(events[0]!.body).toMatchObject({
      actorId: owner.userId,
      payload: {
        programId,
        buildId: build.id,
        variantId: build.variant,
        unitsBuilt: 15,
        workDate: DAY,
        workOrderId: null,
      },
    });
    // A part unit does not fit the contract: nothing new is published and the output still saves.
    await programs.logOutput(owner, 'PEVT', {
      date: DAY,
      entries: [{ buildId: build.id, mode: 'add', qty: '0.5' }],
    });
    events = await sent();
    expect(events).toHaveLength(1);
    await programs.logOutput(owner, 'PEVT', {
      date: DAY,
      entries: [{ buildId: build.id, mode: 'add', qty: '0.5' }],
    });
    events = await sent();
    expect(events).toHaveLength(2);
    expect(events[1]!.body.payload.unitsBuilt).toBe(16);
    expect(events[1]!.body.entityVersion).toBeGreaterThan(events[0]!.body.entityVersion);
  });

  it('a build the warehouse feeds publishes nothing (D7)', async () => {
    await entitle('pulse');
    const build = builds[1]!;
    const { linkRecords } = await import('@kitstak/db/record-links');
    const { db } = await import('@/server/db');
    await linkRecords(db as never, {
      orgId: org.orgId,
      from: { type: 'pm_build', id: build.id },
      to: { type: 'wms_work_order', id: randomUUID() },
      relation: 'created_from',
    });
    const day = (
      await org.query<{ d: string }>(`select build_date::text as d from pm.builds where task_id = $1`, [
        build.id,
      ])
    )[0]!.d;
    await programs.logOutput(owner, 'PEVT', {
      date: day,
      entries: [{ buildId: build.id, mode: 'add', qty: '8' }],
    });
    expect(await sent()).toEqual([]);
  });
});
