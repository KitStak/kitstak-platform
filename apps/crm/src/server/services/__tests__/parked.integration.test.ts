/**
 * OR-31: the CRM lists the updates that stopped after their tries under Automations, Integrations.
 * Orgs are throwaway rows removed afterwards. Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

describe.skipIf(!(await databaseAvailable()))('parked updates in the CRM', { timeout: 60_000 }, async () => {
  const { sql } = await import('drizzle-orm');
  const { db } = await import('@/server/db');
  const { parkedForCrm } = await import('../parked');
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let other: TestOrg;

  beforeAll(async () => {
    fixture = await createTestOrgs([
      { key: 'a', users: { owner: 'owner', member: 'member' } },
      { key: 'b', users: { owner: 'owner' } },
    ]);
    org = fixture.orgs.a!;
    other = fixture.orgs.b!;
  });
  afterAll(async () => {
    for (const each of [org, other])
      if (each) await db.execute(sql`delete from core.event_outbox where org_id = ${each.orgId}::uuid`);
    await fixture?.cleanup();
  });

  const event = async (orgId: string, consumer: string, parked: string | null, kind: string) => {
    const id = randomUUID();
    await db.execute(sql`insert into core.event_outbox(id,org_id,kind,source,entity_id,body)
      values(${id}::uuid,${orgId}::uuid,${kind},'ledger','record','{}')`);
    await db.execute(sql`insert into core.event_deliveries(org_id,event_id,consumer,attempts,parked_at,reason)
      values(${orgId}::uuid,${id}::uuid,${consumer},5,${parked}::timestamptz,${parked ? 'handler_failed' : null})`);
    return id;
  };

  it('lists its own parked updates of this workspace, oldest first, and nothing else', async () => {
    const kind = 'ledger_feed.invalidated.v1';
    const newer = await event(org.orgId, 'crm', '2026-12-02T00:00:00Z', kind);
    const older = await event(org.orgId, 'crm', '2026-12-01T00:00:00Z', kind);
    // Not parked, parked for another app, and parked in another workspace.
    await event(org.orgId, 'crm', null, kind);
    await event(org.orgId, 'pulse', '2026-12-03T00:00:00Z', kind);
    await event(other.orgId, 'crm', '2026-12-03T00:00:00Z', kind);
    const list = await parkedForCrm(await ctxFor(org, 'owner'));
    expect(list?.more).toBe(false);
    expect(list?.rows.map((row) => [row.id, row.kind, row.attempts, row.reason])).toEqual([
      [older, kind, 5, 'handler_failed'],
      [newer, kind, 5, 'handler_failed'],
    ]);
  });

  it('is for owners and admins', async () => {
    await expect(parkedForCrm(await ctxFor(org, 'member'))).rejects.toThrow('permission');
  });
});
