/**
 * The cross-app event inbox (`pm.integration_events`) against the live database, in a throwaway
 * org (architecture finding AF-04). A claim is a lease, not done: processed_at waits until the
 * event was handled, a handler that throws leaves the event for the next drain, a drain that dies
 * lets its lease run out and the event is taken again, and a live lease keeps other drains off.
 * The inbox note for an event goes out once, however many tries it took.
 *
 * Before: the claim set processed_at, so an event whose drain died was never tried again, and a
 * failed batch was handed back after its notes went out, so the retry sent them again.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';

/** Stands in for the link automations of a status change: lets a test make them fail or hang. */
const hook = vi.hoisted(() => ({
  calls: 0,
  impl: null as null | (() => Promise<void>),
}));
vi.mock('@/server/domain/automation-sweep', async (original) => {
  const real = await original<typeof import('@/server/domain/automation-sweep')>();
  return {
    ...real,
    runLinkStatusAutomations: async (...args: Parameters<typeof real.runLinkStatusAutomations>) => {
      hook.calls += 1;
      if (hook.impl) return hook.impl();
      return real.runLinkStatusAutomations(...args);
    },
  };
});

const ready = await databaseReady(['pm.projects', 'pm.integration_events', 'core.organization']);
const TARGET = '00000000-0000-4000-8000-0000000000a4';
const TRIES = 5;

interface EventState {
  readonly processed: boolean;
  readonly leased: boolean;
  readonly attempts: number;
  readonly error: string | null;
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe.skipIf(!ready)('integration events: lease, retry and one note', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let assignee: DomainContext;
  let drain: typeof import('./events').drainIntegrationEvents;

  beforeAll(async () => {
    ({ drainIntegrationEvents: drain } = await import('./events'));
    const { createProject } = await import('@/server/domain/projects');
    const { createTask } = await import('@/server/domain/tasks');
    org = await createTestOrg('pm-event-lease');
    owner = await org.member('owner', 'Lease Owner');
    assignee = await org.member('member', 'Lease Assignee');
    const project = await createProject(owner, { name: 'Acme rollout', key: 'ACL' });
    const task = await createTask(owner, { projectId: project.id, title: 'Kick off Acme' });
    await org.query('update pm.tasks set assignee_id = $2 where id = $1', [task.id, assignee.userId]);
    await org.query(
      `insert into pm.integration_links (org_id, task_id, target_type, target_id) values ($1, $2, 'crm_item', $3)`,
      [org.orgId, task.id, TARGET],
    );
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });
  beforeEach(async () => {
    hook.calls = 0;
    hook.impl = null;
    await org.query('delete from pm.integration_events where org_id = $1', [org.orgId]);
    await org.query(`delete from pm.notifications where org_id = $1 and kind = 'integration'`, [org.orgId]);
  });

  const addEvent = async (): Promise<string> =>
    (
      await org.query<{ id: string }>(
        `insert into pm.integration_events (org_id, source, kind, target_type, target_id, title, before_status, after_status)
         values ($1, 'crm', 'record_status_changed', 'crm_item', $2, 'Acme renewal', 'Proposal', 'Won') returning id::text as id`,
        [org.orgId, TARGET],
      )
    )[0]!.id;
  const state = async (id: string): Promise<EventState | undefined> =>
    (
      await org.query<EventState>(
        `select processed_at is not null as processed, coalesce(claimed_until > now(), false) as leased, attempts, error
           from pm.integration_events where id = $1`,
        [id],
      )
    )[0];
  const notes = async (): Promise<number> =>
    (
      await org.query<{ n: number }>(
        `select count(*)::int as n from pm.notifications where org_id = $1 and user_id = $2 and kind = 'integration'`,
        [org.orgId, assignee.userId],
      )
    )[0]!.n;
  const run = () => drain(owner, { force: true });
  /** Lets a lease or a retry wait run out, as time passing would. */
  const expire = (id: string) =>
    org.query(`update pm.integration_events set claimed_until = now() - interval '1 second' where id = $1`, [
      id,
    ]);
  /** Seconds until the event may be tried again. */
  const waitSeconds = async (id: string): Promise<number> =>
    (
      await org.query<{ s: number }>(
        `select extract(epoch from claimed_until - now())::float as s from pm.integration_events where id = $1`,
        [id],
      )
    )[0]!.s;

  it('a handled event is processed once and its assignee gets one note', async () => {
    const id = await addEvent();
    expect(await run()).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 1, error: null });
    expect(await notes()).toBe(1);
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(1);
    expect(await notes()).toBe(1);
  });

  it('retains completed events for 90 days and never purges exhausted or pending work', async () => {
    const expired = await addEvent();
    const retained = await addEvent();
    const exhausted = await addEvent();
    const pending = await addEvent();
    await org.query(
      `update pm.integration_events set processed_at = now() - case when id=$1 then interval '91 days' else interval '89 days' end
        where id in ($1, $2)`,
      [expired, retained],
    );
    await org.query(
      `update pm.integration_events set created_at = now() - interval '100 days',
        attempts=case when id=$1 then 5 else 1 end, claimed_until=now()+interval '1 minute'
        where id in ($1, $2)`,
      [exhausted, pending],
    );
    await expire(exhausted);
    await addEvent();
    expect(await run()).toBe(1);
    expect(await state(expired)).toBeUndefined();
    expect(await state(retained)).toMatchObject({ processed: true });
    expect(await state(exhausted)).toMatchObject({ processed: false, attempts: 5 });
    expect(await state(pending)).toMatchObject({ processed: false, leased: true });
  });

  it('a handler that throws leaves the event waiting with its error, and the next drain handles it once', async () => {
    const id = await addEvent();
    hook.impl = () => Promise.reject(new Error('CRM did not answer', { cause: { code: 'ETIMEDOUT' } }));
    expect(await run()).toBe(0);
    expect(await state(id)).toEqual({
      processed: false,
      leased: true,
      attempts: 1,
      error: 'timeout',
    });
    expect(await notes()).toBe(0);
    hook.impl = null;
    await expire(id);
    expect(await run()).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 2, error: null });
    expect(await notes()).toBe(1);
  });

  it('a claim is a lease: the event is held, not done, and a second drain cannot take it', async () => {
    const id = await addEvent();
    const started = deferred();
    const gate = deferred();
    hook.impl = () => {
      started.resolve();
      return gate.promise;
    };
    const first = run();
    await started.promise;
    expect(await state(id)).toMatchObject({ processed: false, leased: true, attempts: 1 });
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(1);
    gate.resolve();
    expect(await first).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 1, error: null });
    expect(await notes()).toBe(1);
  });

  it('a lease that ran out (the drain died) is taken again, and the late drain sends no second note', async () => {
    const id = await addEvent();
    const started = deferred();
    const gate = deferred();
    hook.impl = () => {
      started.resolve();
      return gate.promise;
    };
    const stuck = run();
    await started.promise;
    await org.query(
      `update pm.integration_events set claimed_until = now() - interval '1 minute' where id = $1`,
      [id],
    );
    hook.impl = null;
    expect(await run()).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 2, error: null });
    expect(await notes()).toBe(1);
    // The first drain wakes up late: the event is already done, so it changes nothing.
    gate.resolve();
    expect(await stuck).toBe(0);
    expect(await state(id)).toMatchObject({ processed: true, attempts: 2 });
    expect(await notes()).toBe(1);
  });

  it('a late success rolls back its work while the successor still holds the lease', async () => {
    const id = await addEvent();
    const started = deferred();
    const finish = deferred();
    const successor = deferred();
    const resume = deferred();
    const { db } = await import('@/server/db');
    const { sql } = await import('drizzle-orm');
    hook.impl = async () => {
      if (hook.calls === 1) {
        started.resolve();
        await finish.promise;
        await db.execute(sql`update pm.tasks set title='Stale worker' where org_id=${org.orgId}`);
      } else {
        successor.resolve();
        await resume.promise;
      }
    };
    const late = run();
    await started.promise;
    await expire(id);
    const current = run();
    await successor.promise;
    finish.resolve();
    try {
      expect(await late).toBe(0);
      expect(await state(id)).toMatchObject({ processed: false, leased: true, attempts: 2 });
      expect(await notes()).toBe(0);
      expect(await org.query('select title from pm.tasks where org_id=$1', [org.orgId])).toEqual([
        { title: 'Kick off Acme' },
      ]);
    } finally {
      resume.resolve();
      await current;
    }
    expect(await current).toBe(1);
    expect(await notes()).toBe(1);
  });

  it('rolls back domain writes if the handler fails, then retries once', async () => {
    const id = await addEvent();
    const { db } = await import('@/server/db');
    const { sql } = await import('drizzle-orm');
    hook.impl = async () => {
      await db.execute(sql`update pm.tasks set title='Partial write' where org_id=${org.orgId}`);
      throw new Error('Handler failed');
    };
    expect(await run()).toBe(0);
    expect(await org.query('select title from pm.tasks where org_id=$1', [org.orgId])).toEqual([
      { title: 'Kick off Acme' },
    ]);
    expect(await notes()).toBe(0);
    hook.impl = null;
    await expire(id);
    expect(await run()).toBe(1);
    expect(await notes()).toBe(1);
  });

  it('an event that used its five tries is left with its error and not taken again', async () => {
    const id = await addEvent();
    hook.impl = () => Promise.reject(new Error('Still broken'));
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      await expire(id);
      expect(await run()).toBe(0);
      expect(await state(id)).toMatchObject({ processed: false, attempts: attempt, error: 'unexpected' });
    }
    await expire(id);
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(TRIES);
    expect(await notes()).toBe(0);
  });

  it('a failed event waits longer after each try, so a short outage cannot use up its tries', async () => {
    const id = await addEvent();
    hook.impl = () => Promise.reject(new Error('CRM did not answer', { cause: { code: 'ETIMEDOUT' } }));
    expect(await run()).toBe(0);
    expect(await waitSeconds(id)).toBeGreaterThan(25);
    expect(await waitSeconds(id)).toBeLessThanOrEqual(30);
    // Drains that come along during the wait leave it alone.
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(1);
    await expire(id);
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(2);
    expect(await waitSeconds(id)).toBeGreaterThan(55);
    expect(await waitSeconds(id)).toBeLessThanOrEqual(60);
  });

  it('an expired worker cannot extend its retry wait even before another drain takes over', async () => {
    const id = await addEvent();
    const { getDb } = await import('@/server/db');
    // Move the timestamp on both sides of the claim together. Merely expiring the stored
    // timestamp would change the lease identity and only exercise the takeover check.
    type Result = { rows: { id?: string; lease?: string }[] };
    const executor: { execute: (query: import('drizzle-orm').SQL) => PromiseLike<Result> } = getDb();
    const execute = executor.execute.bind(executor);
    const spy = vi.spyOn(executor, 'execute').mockImplementation(async (query) => {
      const result = await execute(query);
      const claim = result.rows.find((row) => row.id === id && row.lease);
      if (claim) {
        const [expired] = await org.query<{ lease: string }>(
          `update pm.integration_events set claimed_until=now()-interval '1 second'
           where id=$1 returning claimed_until::text as lease`,
          [id],
        );
        claim.lease = expired!.lease;
      }
      return result;
    });
    try {
      hook.impl = () => Promise.reject(new Error('Late failure'));
      expect(await run()).toBe(0);
      expect(await state(id)).toEqual({ processed: false, leased: false, attempts: 1, error: null });
    } finally {
      spy.mockRestore();
    }
    hook.impl = null;
    expect(await run()).toBe(1);
    expect(await notes()).toBe(1);
  });

  it('a drain whose lease was taken over cannot release the new holder when it fails', async () => {
    const id = await addEvent();
    const firstStarted = deferred();
    const firstGate = deferred();
    const secondStarted = deferred();
    const secondGate = deferred();
    hook.impl = () => {
      if (hook.calls === 1) {
        firstStarted.resolve();
        return firstGate.promise;
      }
      secondStarted.resolve();
      return secondGate.promise;
    };
    const late = run();
    await firstStarted.promise;
    await expire(id);
    const current = run();
    await secondStarted.promise;
    expect(await state(id)).toMatchObject({ processed: false, leased: true, attempts: 2 });
    // The first drain fails late: the second drain's lease must stay.
    firstGate.reject(new Error('Timed out'));
    expect(await late).toBe(0);
    expect(await state(id)).toMatchObject({ processed: false, leased: true, attempts: 2, error: null });
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(2);
    secondGate.resolve();
    expect(await current).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 2, error: null });
    expect(await notes()).toBe(1);
  });

  it('routes a versioned signal without duplicating work in the old inbox', async () => {
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'projects','active','manual') on conflict do nothing",
      [org.orgId],
    );

    const { db } = await import('@/server/db');
    const { emitRecordStatusChange } = await import('@kitstak/pm-bridge');
    const result = await emitRecordStatusChange(db, {
      orgId: org.orgId,
      source: 'crm',
      target: { type: 'crm_item', id: TARGET },
      status: 'Won',
      previousStatus: 'Proposal',
    });
    expect(result.queued).toBe(true);
    expect(await org.query('select id from pm.integration_events where org_id=$1', [org.orgId])).toHaveLength(
      0,
    );
    hook.impl = () => Promise.reject(new Error('Refresh failed'));
    expect(await run()).toBe(0);
    expect(await notes()).toBe(0);
    const failed = await org.query(
      "update core.event_deliveries set available_at=now() where org_id=$1 and consumer='projects' and attempts=1 and processed_at is null returning event_id",
      [org.orgId],
    );
    expect(failed).toHaveLength(1);
    hook.impl = null;
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
    expect(await notes()).toBe(1);
  }, 60000);

  it('keeps private exception details out of legacy recipe diagnostics', async () => {
    const recipes = await import('./record-triggers');
    const error = new Error('Private query details', { cause: { code: '23505', detail: 'Private row' } });
    const handler = vi.spyOn(recipes, 'runRecordTriggers').mockRejectedValueOnce(error);
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const id = await addEvent();
      await org.query(`update pm.integration_events set payload='{"wake":"crm_deal_won"}' where id=$1`, [id]);
      expect(await run()).toBe(0);
      expect(handler).toHaveBeenCalledOnce();
      expect(await state(id)).toMatchObject({ processed: false, leased: true, error: 'conflict' });
      expect(diagnostics.mock.calls).toEqual([
        ['[integrations] deal won wake failed', { reason: 'conflict' }],
      ]);
    } finally {
      diagnostics.mockRestore();
      handler.mockRestore();
    }
  });

  it('keeps a failed recipe wake pending until a successful sweep', async () => {
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'projects','active','manual') on conflict do nothing",
      [org.orgId],
    );
    await org.query(
      "insert into pm.record_triggers(org_id,kind,name,config,created_by) values($1,'crm_deal_won','Test','{}',null)",
      [org.orgId],
    );
    const { db } = await import('@/server/db');
    const { queueDealWonCheck } = await import('@kitstak/pm-bridge');
    expect(await queueDealWonCheck(db, { orgId: org.orgId, dealId: TARGET })).toBe(true);
    expect(await run()).toBe(0);
    expect(
      await org.query(
        "update core.event_deliveries set available_at=now() where org_id=$1 and consumer='projects' and processed_at is null and attempts=1 returning event_id",
        [org.orgId],
      ),
    ).toHaveLength(1);
    await org.query('update pm.record_triggers set enabled=false where org_id=$1', [org.orgId]);
    expect(await run()).toBe(1);
    expect(await run()).toBe(0);
  }, 60000);
});
