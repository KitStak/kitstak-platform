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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

  it('a handled event is processed once and its assignee gets one note', async () => {
    const id = await addEvent();
    expect(await run()).toBe(1);
    expect(await state(id)).toEqual({ processed: true, leased: false, attempts: 1, error: null });
    expect(await notes()).toBe(1);
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(1);
    expect(await notes()).toBe(1);
  });

  it('a handler that throws leaves the event waiting with its error, and the next drain handles it once', async () => {
    const id = await addEvent();
    hook.impl = () => Promise.reject(new Error('CRM did not answer'));
    expect(await run()).toBe(0);
    expect(await state(id)).toEqual({
      processed: false,
      leased: false,
      attempts: 1,
      error: 'CRM did not answer',
    });
    expect(await notes()).toBe(0);
    hook.impl = null;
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

  it('an event that used its five tries is left with its error and not taken again', async () => {
    const id = await addEvent();
    hook.impl = () => Promise.reject(new Error('Still broken'));
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      expect(await run()).toBe(0);
      expect(await state(id)).toMatchObject({ processed: false, attempts: attempt, error: 'Still broken' });
    }
    expect(await run()).toBe(0);
    expect(hook.calls).toBe(TRIES);
    expect(await notes()).toBe(0);
  });
});
