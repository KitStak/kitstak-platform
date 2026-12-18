/**
 * Change notes from sibling apps (`pulse.bridge_events`): a claim is a five minute lease, a note
 * is done only once it was handled, a failure is tried again later, and five failed tries park it.
 * Skipped when no database answers.
 */
import { sql } from 'drizzle-orm';
import { db, getDb } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { runSync } from './sync';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  BRIDGE_EVENT_MAX_ATTEMPTS,
  claimBridgeEvents,
  finishBridgeEvents,
  syncIfStale,
} from './test-exports';

const ready = await databaseReady();
const TARGET = '00000000-0000-4000-8000-0000000000e1';

interface EventRow {
  id: string;
  attempts: number;
  claimed: boolean;
  processed: boolean;
  last_error: string | null;
}

describe.skipIf(!ready)('bridge events: lease, retry and park', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('pulse-bridge-ev');
    owner = await org.member('owner', 'Events Owner');
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });
  beforeEach(async () => {
    await org.query('delete from pulse.bridge_events where org_id = $1', [org.orgId]);
    await org.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
  });

  const addEvent = async (kind = 'crm_deal_stage_changed'): Promise<string> =>
    (
      await org.query<{ id: string }>(
        `insert into pulse.bridge_events (org_id, kind, target_id, payload) values ($1, $2, $3, '{}'::jsonb) returning id::text as id`,
        [org.orgId, kind, TARGET],
      )
    )[0]!.id;
  const events = () =>
    org.query<EventRow>(
      'select id::text as id, attempts, claimed_at is not null as claimed, processed_at is not null as processed, last_error from pulse.bridge_events where org_id = $1 order by created_at',
      [org.orgId],
    );
  const ageClaims = () =>
    org.query(
      "update pulse.bridge_events set claimed_at = now() - interval '6 minutes' where org_id = $1 and claimed_at is not null",
      [org.orgId],
    );

  it('a claim is a lease, not done: processed_at waits for the note to be handled', async () => {
    const id = await addEvent();
    const claimed = await claimBridgeEvents(owner);
    expect(claimed.bySource.get('crm')?.map((note) => note.id)).toEqual([id]);
    expect(await events()).toEqual([{ id, attempts: 1, claimed: true, processed: false, last_error: null }]);
    // Another request does not take a note someone holds.
    expect((await claimBridgeEvents(owner)).bySource.size).toBe(0);
    await finishBridgeEvents(owner, claimed.bySource.get('crm')!, { outcome: 'done' });
    expect((await events())[0]).toMatchObject({ processed: true, last_error: null });
  });

  it('advances the acquired deadline and both renewals inside a single transaction', async () => {
    const programs = await import('./sync-programs');
    const observations: { advanced: boolean; transaction: string }[] = [];
    const pull = vi.spyOn(programs, 'syncPrograms').mockImplementationOnce(async (_ctx, _tally, options) => {
      let prior: string | null = null;
      for (let i = 0; i < 3; i++) {
        if (i > 0) await options!.renewLease!();
        const [row] = (
          await db.execute<{ deadline: string; advanced: boolean; transaction: string }>(
            sql`SELECT locked_until::text AS deadline, txid_current()::text AS transaction,
                     locked_until > COALESCE(${prior}::timestamptz, now() + interval '5 minutes') AS advanced
              FROM pulse.sync_state WHERE org_id = ${org.orgId} AND source = 'projects'`,
          )
        ).rows;
        observations.push({ advanced: row!.advanced, transaction: row!.transaction });
        prior = row!.deadline;
      }
    });
    try {
      await withOrg(org.orgId, () =>
        runUnitOfWork(
          getDb(),
          async () => {
            const [result] = await runSync(owner, 'projects');
            expect(result?.status).toBe('ok');
          },
          { dryRun: true, beforeCommit: async () => undefined },
        ),
      );
      expect(observations.map((row) => row.advanced)).toEqual([true, true, true]);
      expect(new Set(observations.map((row) => row.transaction)).size).toBe(1);
    } finally {
      pull.mockRestore();
    }
  }, 60000);

  it('renews the final Projects attempt across batches without renewing a superseding note', async () => {
    const id = await addEvent('pm_program_changed');
    const other = await addEvent('pm_time_logged');
    await org.query('update pulse.bridge_events set attempts=$2 where org_id=$1', [
      org.orgId,
      BRIDGE_EVENT_MAX_ATTEMPTS - 1,
    ]);
    const timestamps: string[] = [];
    const record = async () => {
      const [row] = await org.query<{ lease: string }>(
        'select claimed_at::text as lease from pulse.bridge_events where org_id=$1 and id=$2',
        [org.orgId, id],
      );
      timestamps.push(row!.lease);
    };
    const programs = await import('./sync-programs');
    const pull = vi.spyOn(programs, 'syncPrograms').mockImplementationOnce(async (_ctx, _tally, options) => {
      await record();
      await org.query(
        'update pulse.bridge_events set claimed_at=null, attempts=0 where org_id=$1 and id=$2',
        [org.orgId, other],
      );
      await options!.renewLease!();
      await record();
      await options!.renewLease!();
      await record();
    });
    try {
      await syncIfStale({ ...owner, actorKind: 'system' });
      expect(new Set(timestamps).size).toBe(3);
      expect(await events()).toMatchObject([
        { id, processed: true, attempts: BRIDGE_EVENT_MAX_ATTEMPTS, last_error: null },
        { id: other, processed: false, attempts: 0, claimed: false },
      ]);
    } finally {
      pull.mockRestore();
    }
  }, 60000);

  it('keeps CRM, WMS and Ledger claims alive while each source and its successors wait', async () => {
    const detect = await import('@/server/integrations/detect');
    const heartbeat = await import('./sync-heartbeat');
    const actual = heartbeat.withSyncHeartbeat;
    const current = await detect.integrationAvailability(owner);
    const availability = vi
      .spyOn(detect, 'integrationAvailability')
      .mockResolvedValue({ ...current, crm: true, wms: true });
    const renewed: string[] = [];
    const pending = () =>
      org.query<{ id: string; lease: string }>(
        'select id, claimed_at::text as lease from pulse.bridge_events where org_id=$1 and processed_at is null',
        [org.orgId],
      );
    const run = vi
      .spyOn(heartbeat, 'withSyncHeartbeat')
      .mockImplementation(async (ctx, source, lease, work, renewNotes) => {
        if (!renewNotes) return actual(ctx, source, lease, work);
        const before = await pending();
        await actual(
          ctx,
          source,
          lease,
          async () => {
            // Finish while a heartbeat is underway. Settlement must wait for the rotated timestamps.
            vi.advanceTimersByTime(60_000);
          },
          renewNotes,
        );
        const after = await pending();
        if (
          before.length &&
          before.every((row) => after.some((next) => next.id === row.id && next.lease !== row.lease))
        )
          renewed.push(source);
      });
    try {
      await addEvent('ledger_doc_changed');
      await addEvent('wms_work_order_changed');
      await addEvent();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await syncIfStale({ ...owner, actorKind: 'system' });
      expect(renewed.sort()).toEqual(['crm', 'ledger', 'wms']);
      expect(await pending()).toEqual([]);
      expect((await events()).every((row) => row.attempts === 1 && row.last_error === null)).toBe(true);
    } finally {
      vi.useRealTimers();
      run.mockRestore();
      availability.mockRestore();
    }
  }, 60000);

  it('rejects an expired lease even before another worker reclaims it', async () => {
    const id = await addEvent();
    await claimBridgeEvents(owner);
    const expired = await org.query<{ id: string; lease: string }>(
      "update pulse.bridge_events set claimed_at=now()-interval '6 minutes' where org_id=$1 and id=$2 returning id, claimed_at::text as lease",
      [org.orgId, id],
    );
    expect(expired).toHaveLength(1);
    await finishBridgeEvents(owner, expired, { outcome: 'done' });
    expect((await events())[0]).toMatchObject({ processed: false, attempts: 1 });
  });

  it('rejects late success, failure and busy responses after another worker reclaimed the lease', async () => {
    const id = await addEvent();
    const old = (await claimBridgeEvents(owner)).bySource.get('crm')!;
    await ageClaims();
    const fresh = (await claimBridgeEvents(owner)).bySource.get('crm')!;
    await finishBridgeEvents(owner, old, { outcome: 'busy' });
    await finishBridgeEvents(owner, old, { outcome: 'failed', error: 'Stale response' });
    await finishBridgeEvents(owner, old, { outcome: 'done' });
    expect(await events()).toEqual([{ id, attempts: 2, claimed: true, processed: false, last_error: null }]);
    await finishBridgeEvents(owner, fresh, { outcome: 'done' });
    expect((await events())[0]).toMatchObject({ processed: true });
  });

  it('keeps notes retriable when Ledger and CRM readiness is uncertain', async () => {
    const detect = await import('@/server/integrations/detect');
    const ledger = await import('./sync-ledger');
    const current = await detect.integrationAvailability(owner);
    const availability = vi
      .spyOn(detect, 'integrationAvailability')
      .mockResolvedValue({ ...current, crm: false });
    const readiness = vi.spyOn(ledger, 'ledgerReadiness').mockResolvedValue(null);
    try {
      await addEvent('ledger_doc_changed');
      await addEvent();
      await syncIfStale({ ...owner, actorKind: 'system' });
      expect(await events()).toHaveLength(2);
      for (const event of await events())
        expect(event).toMatchObject({
          processed: false,
          claimed: true,
          attempts: 1,
          last_error: 'Source availability unknown.',
        });
    } finally {
      availability.mockRestore();
      readiness.mockRestore();
    }
  }, 60000);

  it('acknowledges only the Ledger notes claimed before the pull began', async () => {
    const first = await addEvent('ledger_doc_changed');
    const ledger = await import('./sync-ledger');
    const readiness = vi.spyOn(ledger, 'ledgerReadiness').mockResolvedValue(true);
    const run = vi.spyOn(ledger, 'runLedgerSync').mockImplementationOnce(async () => {
      await org.query(
        "insert into pulse.bridge_events(org_id,kind,target_id) values ($1,'ledger_doc_changed','late')",
        [org.orgId],
      );
      return { status: 'ok', created: 0, updated: 0, removed: 0, skippedClosed: 0, message: 'OK' };
    });
    try {
      await syncIfStale({ ...owner, actorKind: 'system' });
      expect(run).toHaveBeenCalledTimes(1);
      expect(await events()).toMatchObject([
        { id: first, processed: true, attempts: 1 },
        { processed: false, claimed: false, attempts: 0 },
      ]);
    } finally {
      readiness.mockRestore();
      run.mockRestore();
    }
  }, 60000);

  it('a failed note is tried again after the lease runs out, and parks after five tries', async () => {
    const id = await addEvent();
    for (let attempt = 1; attempt <= BRIDGE_EVENT_MAX_ATTEMPTS; attempt += 1) {
      const claimed = await claimBridgeEvents(owner);
      expect(claimed.bySource.get('crm')?.map((note) => note.id)).toEqual([id]);
      await finishBridgeEvents(owner, claimed.bySource.get('crm')!, {
        outcome: 'failed',
        error: `CRM did not answer (${attempt})`,
      });
      const [row] = await events();
      expect(row).toMatchObject({
        attempts: attempt,
        last_error: `CRM did not answer (${attempt})`,
        processed: attempt === BRIDGE_EVENT_MAX_ATTEMPTS,
      });
      if (attempt < BRIDGE_EVENT_MAX_ATTEMPTS) {
        // Still inside the lease: not taken again yet.
        expect((await claimBridgeEvents(owner)).bySource.size).toBe(0);
        await ageClaims();
      }
    }
    // Parked notes are never taken again, and a new change for the same record can be noted.
    await ageClaims();
    expect((await claimBridgeEvents(owner)).bySource.size).toBe(0);
    await expect(addEvent()).resolves.toBeTruthy();
  });

  it('a note dropped mid run is retaken after five minutes, and parked once it used its tries', async () => {
    const id = await addEvent();
    await org.query(
      `update pulse.bridge_events set attempts = $2, claimed_at = now() - interval '6 minutes' where id = $1`,
      [id, BRIDGE_EVENT_MAX_ATTEMPTS],
    );
    expect((await claimBridgeEvents(owner)).bySource.size).toBe(0);
    const [row] = await events();
    expect(row).toMatchObject({ processed: true });
    expect(row?.last_error).toMatch(/Gave up after 5 tries/);
  });

  it.each(['read_only', 'locked', 'unavailable'] as const)(
    'leaves bridge events unclaimed on %s access',
    async (access) => {
      const entitlements = await import('@/server/entitlements');
      const gate = vi.spyOn(entitlements, 'orgPulseAccess');
      if (access === 'unavailable') gate.mockRejectedValue(new Error('unavailable'));
      else gate.mockResolvedValue(access);
      try {
        const id = await addEvent('wms_work_order_changed');
        await syncIfStale({ ...owner, actorKind: 'system' }, 'page');
        expect(await events()).toEqual([
          { id, attempts: 0, claimed: false, processed: false, last_error: null },
        ]);
      } finally {
        gate.mockRestore();
      }
    },
    60_000,
  );

  it('when another sync holds the app, the note is given back and taken on the next load', async () => {
    const id = await addEvent();
    await org.query(
      `insert into pulse.sync_state (org_id, source, locked_until) values ($1, 'crm', now() + interval '5 minutes')
       on conflict (org_id, source) do update set locked_until = excluded.locked_until`,
      [org.orgId],
    );
    await syncIfStale({ ...owner, actorKind: 'system' });
    expect(await events()).toEqual([{ id, attempts: 0, claimed: false, processed: false, last_error: null }]);
    await org.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
    await syncIfStale({ ...owner, actorKind: 'system' });
    expect((await events())[0]).toMatchObject({ attempts: 1, processed: true, last_error: null });
  }, 60_000);

  it('settles a note when the workspace has explicitly turned off the source', async () => {
    const entitlements = await import('@/server/entitlements');
    const original = entitlements.orgSiblingLevels;
    const gate = vi.spyOn(entitlements, 'orgSiblingLevels').mockImplementation(async (...args) => ({
      ...(await original(...args)),
      wms: 'off' as const,
    }));
    try {
      await addEvent('wms_work_order_changed');
      await syncIfStale({ ...owner, actorKind: 'system' });
      expect((await events())[0]).toMatchObject({ processed: true, last_error: null });
    } finally {
      gate.mockRestore();
    }
  }, 60_000);

  it('does not queue for a workspace without Pulse', async () => {
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { emitBridgeEvent } = await import('@kitstak/pulse-bridge');
    const client = drizzle(process.env.DATABASE_URL!);
    try {
      await client.transaction(async (tx) => {
        const { sql } = await import('drizzle-orm');
        await tx.execute(sql`delete from core.entitlements where org_id=${org.orgId} and module='pulse'`);
        expect(await emitBridgeEvent(tx, org, { kind: 'crm_deal_stage_changed', targetId: TARGET })).toEqual({
          queued: false,
        });
      });
    } finally {
      await client.$client.end();
    }
  });
  it('routes a versioned signal without duplicating work in the old inbox', async () => {
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'pulse','active','manual') on conflict do nothing",
      [org.orgId],
    );

    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { emitBridgeEvent } = await import('@kitstak/pulse-bridge');
    const client = drizzle(process.env.DATABASE_URL!);
    try {
      await expect(
        client.transaction(async (tx) => {
          await emitBridgeEvent(tx, org, { kind: 'crm_deal_stage_changed', targetId: TARGET });
          throw new Error('Source rejected');
        }),
      ).rejects.toThrow('Source rejected');
      expect(
        await org.query('select id from core.event_outbox where org_id=$1 and entity_id=$2', [
          org.orgId,
          TARGET,
        ]),
      ).toHaveLength(0);
      const result = await emitBridgeEvent(client, org, {
        kind: 'crm_deal_stage_changed',
        targetId: TARGET,
      });
      expect(result.queued).toBe(true);
      expect(
        (await emitBridgeEvent(client, org, { kind: 'crm_deal_stage_changed', targetId: TARGET })).queued,
      ).toBe(true);
    } finally {
      await client.$client.end();
    }
    expect(await events()).toHaveLength(0);
    for (let i = 0; i < 2; i++) await syncIfStale({ ...owner, actorKind: 'system' });
    const done = await org.query(
      "select event_id from core.event_deliveries where org_id=$1 and consumer='pulse' and processed_at is not null and attempts=0",
      [org.orgId],
    );
    expect(done).toHaveLength(2);
  }, 60000);

  it('retries uncertain Ledger and CRM availability before acknowledging either signal', async () => {
    const detect = await import('@/server/integrations/detect');
    const ledger = await import('./sync-ledger');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { emitBridgeEvent } = await import('@kitstak/pulse-bridge');
    const client = drizzle(process.env.DATABASE_URL!);
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'pulse','active','manual') on conflict do nothing",
      [org.orgId],
    );
    const target = TARGET + '-retry';
    try {
      for (const kind of ['ledger_doc_changed', 'crm_deal_stage_changed'] as const)
        await emitBridgeEvent(client, org, { kind, targetId: target });
    } finally {
      await client.$client.end();
    }
    const current = await detect.integrationAvailability(owner);
    const availability = vi
      .spyOn(detect, 'integrationAvailability')
      .mockResolvedValue({ ...current, crm: false });
    const readiness = vi.spyOn(ledger, 'ledgerReadiness').mockResolvedValue(null);
    const system = { ...owner, actorKind: 'system' as const };
    const state = () =>
      org.query(
        "select attempts, processed_at is not null as done from core.event_deliveries d join core.event_outbox e on (d.org_id,d.event_id)=(e.org_id,e.id) where d.org_id=$1 and d.consumer='pulse' and e.entity_id=$2",
        [org.orgId, target],
      );
    try {
      await syncIfStale(system);
      await syncIfStale(system);
      expect(await state()).toEqual([
        { attempts: 1, done: false },
        { attempts: 1, done: false },
      ]);
    } finally {
      availability.mockRestore();
      readiness.mockRestore();
    }
    await org.query(
      "update core.event_deliveries set available_at=now() where org_id=$1 and consumer='pulse' and processed_at is null",
      [org.orgId],
    );
    await syncIfStale(system);
    expect(await state()).toEqual([
      { attempts: 1, done: true },
      { attempts: 1, done: true },
    ]);
  }, 60000);
});
