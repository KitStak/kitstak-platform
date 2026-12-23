/**
 * OR-31: Pulse's Connected apps lists the updates that stopped after their tries. Read as the plain
 * pulse role with the guard on, so it also proves the role may read what Portal lists for Pulse.
 * Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from './_shared';
import { parkedForPulse } from './parked';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('parked updates in Pulse', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('pulse-parked');
    other = await createTestOrg('pulse-parked-b');
    owner = await org.member('owner', 'Parked Owner');
  });
  afterAll(async () => {
    for (const each of [org, other]) {
      await each?.query('delete from core.event_outbox where org_id = $1', [each.orgId]);
      await each?.destroy();
    }
  });

  const event = async (
    at: TestOrg,
    source: string,
    kind: string,
    consumer: string,
    parked: string | null,
  ) => {
    const id = randomUUID();
    await at.query(
      "insert into core.event_outbox(id,org_id,kind,source,entity_id,body) values($1,$2,$3,$4,'record','{}')",
      [id, at.orgId, kind, source],
    );
    await at.query(
      `insert into core.event_deliveries(org_id,event_id,consumer,attempts,parked_at,reason)
       values($1,$2,$3,5,$4::timestamptz,case when $4::timestamptz is null then null else 'handler_failed' end)`,
      [at.orgId, id, consumer, parked],
    );
    return id;
  };

  it('lists its own parked updates of this workspace, oldest first, and nothing else', async () => {
    const kinds = [
      ['ledger', 'ledger_document.changed.v1'],
      ['wms', 'work_order.released.v1'],
      ['wms', 'shipment.confirmed.v1'],
      ['crew', 'time_entry.approved.v1'],
      ['projects', 'production.completed.v1'],
      ['wms', 'work_order.changed.v1'],
      ['crm', 'deal.stage_changed.v1'],
      ['projects', 'project.time_logged.v1'],
      ['projects', 'program.changed.v1'],
      ['wms', 'wms_feed.invalidated.v1'],
      ['crew', 'crew_feed.invalidated.v1'],
      ['ledger', 'ledger_feed.invalidated.v1'],
    ] as const;
    const ids: string[] = [];
    for (const [at, [source, kind]] of kinds.entries())
      ids.push(await event(org, source, kind, 'pulse', `2026-12-02T00:00:${String(at).padStart(2, '0')}Z`));
    // A parked note of the older inbox, written before them all.
    const note = randomUUID();
    await org.query(
      "insert into pulse.bridge_events(org_id,id,kind,target_id,attempts,processed_at,last_error,created_at) values($1,$2::uuid,'pm_program_changed',$2::text,5,now(),'private','2026-12-01T00:00:00Z')",
      [org.orgId, note],
    );
    // Not parked, parked for another app, and parked in another workspace.
    await event(org, 'ledger', 'ledger_document.changed.v1', 'pulse', null);
    await event(org, 'ledger', 'ledger_document.changed.v1', 'crew', '2026-12-03T00:00:00Z');
    await event(other, 'ledger', 'ledger_document.changed.v1', 'pulse', '2026-12-03T00:00:00Z');
    const list = await parkedForPulse(owner);
    expect(list?.more).toBe(false);
    expect(list?.rows.map((row) => [row.id, row.kind, row.attempts, row.reason])).toEqual([
      [note, 'pm_program_changed', 5, 'handler_failed'],
      ...kinds.map(([, kind], at) => [ids[at], kind, 5, 'handler_failed']),
    ]);
  });

  it('is for people who manage settings', async () => {
    const member = await org.member('member', 'Parked Member');
    await expect(parkedForPulse(member)).rejects.toThrow();
  });
});
