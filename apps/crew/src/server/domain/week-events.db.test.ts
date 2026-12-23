/**
 * `time_entry.approved.v1` against the local database with the guard on (EVT-06): approving a week
 * publishes one event with the approved hours and one delivery to Pulse, only when the workspace
 * has Pulse; a reopen and a second approval publish the next version once; `crew_app` cannot add
 * another kind, another source, another consumer or another workspace's event. Skipped with no
 * database.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workflowContracts } from '@kitstak/contracts';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { weekStartOf, zonedToUtc } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { approveWeek, readTimesheet, reopenWeek } from './approvals';
import { createPerson } from './people';
import { recordPunch } from './punches';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { publishWeekApproved } from './week-events';
import { siteWeekDays } from './week-hours';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';
const KIND = 'time_entry.approved.v1';

interface World {
  org: TestOrg;
  owner: DomainContext;
  site: string;
  person: string;
}

describe.skipIf(!ready)('Crew publishes time_entry.approved.v1', { timeout: 120_000 }, () => {
  const week = addDays(weekStartOf(todayInZone(TZ), 0), -14);
  let withPulse: World;
  let alone: World;

  async function world(label: string, pulse: boolean): Promise<World> {
    const org = await createTestOrg(label);
    const owner = await org.member('owner', 'Event Owner');
    if (pulse)
      await org.query(
        "insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')",
        [randomUUID(), org.orgId],
      );
    const site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: owner.userId, role: 'payroll' }).catch(() => undefined);
    const person = (
      await createPerson(owner, { number: '7001', firstName: 'Ada', lastName: 'Tester', homeSiteId: site })
    ).id;
    for (const [day, kind, time] of [
      [1, 'in', '07:00'],
      [1, 'out', '15:00'],
      [2, 'in', '07:00'],
      [2, 'out', '15:30'],
    ] as const)
      await withOrg(owner.orgId, () =>
        db.transaction((tx) =>
          recordPunch(tx, owner.orgId, {
            personId: person,
            siteId: site,
            kind,
            breakKind: null,
            at: zonedToUtc(addDays(week, day), time, TZ),
            source: 'web',
            createdBy: owner.userId,
          }),
        ),
      );
    return { org, owner, site, person };
  }

  async function approve(w: World) {
    const view = await readTimesheet(w.owner, { siteId: w.site, week });
    return approveWeek(w.owner, {
      siteId: w.site,
      weekStart: week,
      accepted: view.warnings.map((issue) => ({ personId: issue.personId, workDate: issue.workDate })),
      hoursHash: view.hoursHash,
    });
  }

  const events = (w: World) =>
    w.org.query<{ id: string; entity_id: string; body: unknown; consumers: string[] }>(
      `select e.id::text, e.entity_id, e.body,
              coalesce(array_agg(d.consumer order by d.consumer) filter (where d.consumer is not null), '{}') as consumers
         from core.event_outbox e left join core.event_deliveries d on d.event_id = e.id
        where e.org_id = $1 and e.kind = $2 group by e.id, e.sequence_no order by e.sequence_no`,
      [w.org.orgId, KIND],
    );

  beforeAll(async () => {
    withPulse = await world('crew-evt', true);
    alone = await world('crew-evt-alone', false);
  }, 240_000);

  afterAll(async () => {
    for (const w of [withPulse, alone]) {
      if (!w) continue;
      await w.org.query('delete from core.event_outbox where org_id = $1', [w.org.orgId]);
      await w.org.destroy();
    }
  });

  it('publishes the approved hours once, addressed to Pulse only', async () => {
    await approve(withPulse);
    const rows = await events(withPulse);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.consumers).toEqual(['pulse']);
    expect(rows[0]!.entity_id).toBe(`${withPulse.site}:${week}`);
    const event = workflowContracts[KIND].schema.parse(rows[0]!.body);
    expect(event.tenantId).toBe(withPulse.org.orgId);
    expect(event.actorId).toBe(withPulse.owner.userId);
    expect(event.payload.entries).toEqual([
      {
        personId: withPulse.person,
        workDate: addDays(week, 1),
        laborClassId: null,
        jobId: null,
        regular: 800,
        overtime: 0,
        doubleTime: 0,
      },
      {
        personId: withPulse.person,
        workDate: addDays(week, 2),
        laborClassId: null,
        jobId: null,
        regular: 850,
        overtime: 0,
        doubleTime: 0,
      },
    ]);
  });

  it('publishes nothing on reopen and the next version on the second approval', async () => {
    await reopenWeek(withPulse.owner, {
      siteId: withPulse.site,
      weekStart: week,
      reason: 'One more look at Tuesday',
    });
    expect(await events(withPulse)).toHaveLength(1);
    await approve(withPulse);
    const rows = await events(withPulse);
    expect(rows).toHaveLength(2);
    const [first, second] = rows.map((row) => workflowContracts[KIND].schema.parse(row.body));
    expect(second!.entityVersion).toBeGreaterThan(first!.entityVersion ?? 0);
    expect(second!.eventId).not.toBe(first!.eventId);
    expect(rows[1]!.consumers).toEqual(['pulse']);
  });

  it('publishes nothing for a workspace without Pulse, and the approval still commits', async () => {
    const result = await approve(alone);
    expect(result.people).toBe(1);
    expect(await events(alone)).toEqual([]);
  });

  it('lists the entries by day, then person, whatever order the days were read in (F-205)', async () => {
    const { org, owner, site, person } = withPulse;
    const second = (
      await createPerson(owner, { number: '7002', firstName: 'Bo', lastName: 'Tester', homeSiteId: site })
    ).id;
    await withOrg(org.orgId, () =>
      db.transaction(async (tx) => {
        const read = await siteWeekDays(tx, org.orgId, site, week);
        const days = [...read, ...read.map((day) => ({ ...day, personId: second }))].sort(
          (a, b) => b.workDate.localeCompare(a.workDate) || b.personId.localeCompare(a.personId),
        );
        await publishWeekApproved(tx, owner, { siteId: site, weekStart: week, version: 1000, days });
      }),
    );
    const event = workflowContracts[KIND].schema.parse((await events(withPulse)).at(-1)!.body);
    expect(event.entityVersion).toBe(1000);
    const people = [person, second].sort();
    expect(event.payload.entries.map((entry) => [entry.workDate, entry.personId])).toEqual(
      [1, 2].flatMap((day) => people.map((id) => [addDays(week, day), id])),
    );
  });

  it('refuses every other kind, source, consumer and workspace from the Crew login', async () => {
    const org = withPulse.org.orgId;
    const [own] = await events(withPulse);
    const add = (target: string, source: string, kind: string) =>
      withOrg(org, () =>
        db.execute(
          sql`insert into core.event_outbox(id,org_id,source,kind,entity_id,body)
              values(${randomUUID()},${target}::uuid,${source},${kind},'x','{}'::jsonb)`,
        ),
      );
    await expect(add(org, 'crew', 'invoice.paid.v1')).rejects.toThrow();
    await expect(add(org, 'ledger', KIND)).rejects.toThrow();
    await expect(add(alone.org.orgId, 'crew', KIND)).rejects.toThrow();
    const deliver = (target: string, consumer: string) =>
      withOrg(org, () =>
        db.execute(
          sql`insert into core.event_deliveries(org_id,event_id,consumer)
              values(${target}::uuid,${own!.id}::uuid,${consumer})`,
        ),
      );
    await expect(deliver(org, 'ledger')).rejects.toThrow();
    // Its own receipts are read and update only: it cannot address a delivery to itself.
    await expect(deliver(org, 'crew')).rejects.toThrow();
    await expect(deliver(alone.org.orgId, 'pulse')).rejects.toThrow();
    // The six refusals above are the point of this test; any other one still fails the file.
    expect(dbGuardRefusals(true)).toHaveLength(6);
    // It sees whether its own workspace has Pulse and nothing else about subscriptions.
    const seen = await withOrg(org, () =>
      db.execute(sql`select org_id::text, module from core.entitlements`),
    );
    expect(seen.rows).toEqual([{ org_id: org, module: 'pulse' }]);
  });
});
