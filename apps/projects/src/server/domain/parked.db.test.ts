/**
 * OR-31: Projects lists the updates that stopped after their tries under Settings, Integrations.
 * Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { parkedForProjects } from './parked';

const ready = await databaseReady(['pm.integration_events', 'core.event_recoveries']);

describe.skipIf(!ready)('parked updates in Projects', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('projects-parked');
    other = await createTestOrg('projects-parked-b');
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
      ['wms', 'inventory.received.v1'],
      ['wms', 'wms_feed.invalidated.v1'],
    ] as const;
    const ids: string[] = [];
    for (const [at, [source, kind]] of kinds.entries())
      ids.push(
        await event(org, source, kind, 'projects', `2026-12-02T00:00:${String(at).padStart(2, '0')}Z`),
      );
    // A parked note of the older inbox, written before them all.
    const note = randomUUID();
    await org.query(
      "insert into pm.integration_events(org_id,id,source,kind,attempts,claimed_until,created_at) values($1,$2::uuid,'crm','record_status_changed',5,now()-interval '1 minute','2026-12-01T00:00:00Z')",
      [org.orgId, note],
    );
    // Not parked, parked for another app, and parked in another workspace.
    await event(org, 'wms', 'inventory.received.v1', 'projects', null);
    await event(org, 'wms', 'inventory.received.v1', 'crew', '2026-12-03T00:00:00Z');
    await event(other, 'wms', 'inventory.received.v1', 'projects', '2026-12-03T00:00:00Z');
    const list = await parkedForProjects(owner);
    expect(list?.more).toBe(false);
    expect(list?.rows.map((row) => [row.id, row.kind, row.attempts, row.reason])).toEqual([
      [note, 'record_status_changed', 5, 'handler_failed'],
      ...kinds.map(([, kind], at) => [ids[at], kind, 5, 'handler_failed']),
    ]);
  });

  it('is for people who manage the workspace', async () => {
    const member = await org.member('member', 'Parked Member');
    await expect(parkedForProjects(member)).rejects.toThrow();
  });
});
