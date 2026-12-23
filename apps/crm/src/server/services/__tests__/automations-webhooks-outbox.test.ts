/**
 * Webhook outbox + transport: pure retry / concurrency helpers, DNS-pinned private-address
 * blocking, capped response reads, and (against the dev DB, skipped when unreachable) that a
 * rolled-back item mutation never reaches the endpoint while a committed one does, and that
 * deliveries of an org below full access are held (not dropped, not failed) and go out once access
 * is back, or are dropped with a log line after 30 days (LC-2, LC-7).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret-1234';

type Access = 'full' | 'read_only' | 'locked' | 'error';
const crmAccess = vi.hoisted(() => ({ byOrg: new Map<string, string>() }));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgCrmAccess: async (orgId: string) => {
    const access = crmAccess.byOrg.get(orgId) ?? 'full';
    if (access === 'error') throw new Error('entitlements down');
    return access;
  },
}));
const setAccess = (orgId: string, access: Access) => crmAccess.byOrg.set(orgId, access);

describe('outbox helpers (pure)', async () => {
  const { afterFailure, mapLimit, MAX_ATTEMPTS, RETRY_BACKOFF_MS } =
    await import('../automations-webhooks-outbox');

  it('backs off 1m / 5m / 30m / 2h, then gives up', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const delays = [1, 2, 3, 4].map((attempt) => {
      const next = afterFailure(attempt, now);
      return next.giveUp ? null : next.nextAttemptAt.getTime() - now.getTime();
    });
    expect(delays).toEqual([...RETRY_BACKOFF_MS]);
    expect(afterFailure(MAX_ATTEMPTS, now)).toEqual({ giveUp: true });
  });

  it('runs at most N tasks at once', async () => {
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      done.push(n);
      active -= 1;
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('transport', async () => {
  const { postWebhook, pinnedLookup, EgressBlockedError } = await import('../automations-webhooks-transport');
  const { isPrivateAddress } = await import('../automations-webhooks');
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/big') {
        response.end('x'.repeat(50_000));
        return;
      }
      if (request.url === '/redirect') {
        response.statusCode = 302;
        response.setHeader('location', 'http://example.com');
        response.end();
        return;
      }
      response.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const options = { timeoutMs: 2_000, maxResponseBytes: 1_000, blockPrivate: false, isPrivateAddress };

  it('posts, caps the response body and never follows redirects', async () => {
    expect(await postWebhook(new URL(`${base}/ok`), {}, '{}', options)).toEqual({ status: 200, body: 'ok' });
    const big = await postWebhook(new URL(`${base}/big`), {}, '{}', options);
    expect(big.body).toHaveLength(1_000);
    expect((await postWebhook(new URL(`${base}/redirect`), {}, '{}', options)).status).toBe(302);
  });

  it('blocks private targets when strict, including names that resolve privately', async () => {
    await expect(
      postWebhook(new URL(`${base}/ok`), {}, '{}', { ...options, blockPrivate: true }),
    ).rejects.toBeInstanceOf(EgressBlockedError);
    const lookup = pinnedLookup(isPrivateAddress);
    const error = await new Promise<unknown>((resolve) => lookup('localhost', {}, (err) => resolve(err)));
    expect(error).toBeInstanceOf(EgressBlockedError);
  });
});

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

describe.skipIf(!available)('outbox delivery (integration)', async () => {
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createItem } = await import('../items');
  const { inTransaction } = await import('../context');
  const hooks = await import('../automations-webhooks');
  const { drainWebhookOutbox } = await import('../automations-webhooks-outbox');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let boardId: string;
  let server: Server;
  let endpoint: string;
  const received: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        received.push(body);
        response.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    fixture = await createTestOrgs([{ key: 'a', users: { owner: 'owner' } }]);
    org = fixture.orgs.a as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Ops', color: 'blue', kind: 'open' });
    const board = await createBoard(owner, {
      workspaceId: workspace.id,
      name: 'Outbox',
      templateId: 'crm-deals',
      privacy: 'main',
      withSampleData: false,
    });
    boardId = board.id;
  });

  afterAll(async () => {
    await fixture?.cleanup();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('does not deliver events from a rolled-back transaction, delivers committed ones', async () => {
    const owner = await ctxFor(org, 'owner');
    const created = await hooks.createWebhook(owner, boardId, { url: endpoint, events: ['item.created'] });
    const before = received.length;
    await expect(
      inTransaction(owner, async (tx) => {
        await createItem(tx, boardId, { name: 'Rolled back' });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    await drainWebhookOutbox();
    expect(received.slice(before).some((body) => body.includes('Rolled back'))).toBe(false);

    const item = await createItem(owner, boardId, { name: 'Committed' });
    await vi.waitFor(
      async () => {
        await drainWebhookOutbox();
        expect(received.slice(before).some((body) => body.includes(item.id))).toBe(true);
      },
      { timeout: 5_000 },
    );
    await hooks.deleteWebhook(owner, created.webhook.id);
  });
});

describe.skipIf(!available)('outbox delivery below full access (integration)', async () => {
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createItem } = await import('../items');
  const hooks = await import('../automations-webhooks');
  const outbox = await import('../automations-webhooks-outbox');
  const { db } = await import('@/server/db');
  const { auditLog } = await import('@/server/db/schema');
  const { and, eq, sql } = await import('drizzle-orm');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let server: Server;
  let endpoint: string;
  const received: string[] = [];
  const setups: Record<'held' | 'full', { org: TestOrg; boardId: string; webhookId: string }> = {} as never;

  const outboxRows = (webhookId: string) =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, outbox.OUTBOX_ACTION), eq(auditLog.targetId, webhookId)));
  const deliveryLog = (webhookId: string) =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'webhook.delivery'), eq(auditLog.targetId, webhookId)));
  const delivered = (text: string) => received.some((body) => body.includes(text));

  // The test config turns allow-all on for every app (F-108), and the outbox's job rule honors it
  // (F-122) offline. Deliveries run with it off unless testing the hosted billing bypass.
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterEach(() => {
    vi.useRealTimers();
    crmAccess.byOrg.clear();
    vi.unstubAllEnvs();
  });

  beforeAll(async () => {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        received.push(body);
        response.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    fixture = await createTestOrgs([
      { key: 'held', users: { owner: 'owner' } },
      { key: 'full', users: { owner: 'owner' } },
    ]);
    for (const key of ['held', 'full'] as const) {
      const org = fixture.orgs[key] as TestOrg;
      const owner = await ctxFor(org, 'owner');
      const workspace = await createWorkspace(owner, { name: 'Ops', color: 'blue', kind: 'open' });
      const board = await createBoard(owner, {
        workspaceId: workspace.id,
        name: 'Outbox',
        templateId: 'crm-deals',
        privacy: 'main',
        withSampleData: false,
      });
      const created = await hooks.createWebhook(owner, board.id, { url: endpoint, events: ['item.created'] });
      setups[key] = { org, boardId: board.id, webhookId: created.webhook.id };
    }
  });

  afterAll(async () => {
    vi.useRealTimers();
    crmAccess.byOrg.clear();
    await fixture?.cleanup();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('holds delivery for a disabled CRM on hosted Preview even with billing bypassed', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    const { org, boardId, webhookId } = setups.full;
    const owner = await ctxFor(org, 'owner');
    setAccess(org.orgId, 'locked');
    const item = await createItem(owner, boardId, { name: 'Held by workspace setting' });
    await outbox.drainWebhookOutbox();
    expect(delivered(item.id)).toBe(false);
    expect(await outboxRows(webhookId)).toHaveLength(1);
    setAccess(org.orgId, 'full');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + outbox.HOLD_RECHECK_MS + 60_000 });
    await vi.waitFor(
      async () => {
        await outbox.drainWebhookOutbox();
        expect(delivered(item.id)).toBe(true);
      },
      { timeout: 5_000 },
    );
  });

  it('holds a view only, locked or unreadable org, delivers the full org, then delivers the held rows once access is back', async () => {
    const held = setups.held;
    const full = setups.full;
    const heldOwner = await ctxFor(held.org, 'owner');
    const fullOwner = await ctxFor(full.org, 'owner');
    const heldIds: string[] = [];
    for (const access of ['read_only', 'locked', 'error'] as const) {
      setAccess(held.org.orgId, access);
      const heldItem = await createItem(heldOwner, held.boardId, { name: `Held while ${access}` });
      heldIds.push(heldItem.id);
      const fullItem = await createItem(fullOwner, full.boardId, { name: `Full next to ${access}` });
      await vi.waitFor(
        async () => {
          await outbox.drainWebhookOutbox();
          expect(delivered(fullItem.id)).toBe(true);
        },
        { timeout: 5_000 },
      );
      expect(delivered(heldItem.id)).toBe(false);
    }
    // Held, not dropped and not failed: still pending, attempts unchanged, nothing on the delivery log.
    const rows = await outboxRows(held.webhookId);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.metadata).toMatchObject({ state: 'pending', attempts: 0 });
    expect(await deliveryLog(held.webhookId)).toHaveLength(0);

    // Access is back: once the hold time has passed, every held row goes out.
    setAccess(held.org.orgId, 'full');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + outbox.HOLD_RECHECK_MS + 60_000 });
    await vi.waitFor(
      async () => {
        await outbox.drainWebhookOutbox();
        for (const id of heldIds) expect(delivered(id)).toBe(true);
      },
      { timeout: 5_000 },
    );
    vi.useRealTimers();
    expect(await outboxRows(held.webhookId)).toHaveLength(0);
  });

  it('drops a delivery held for more than 30 days, with a line on the webhook log, never on a failed read', async () => {
    const held = setups.held;
    const owner = await ctxFor(held.org, 'owner');
    // The access read fails: an old delivery is held again, never dropped.
    setAccess(held.org.orgId, 'error');
    const item = await createItem(owner, held.boardId, { name: 'Held too long' });
    const [row] = await outboxRows(held.webhookId);
    expect(row).toBeDefined();
    await db
      .update(auditLog)
      .set({ createdAt: new Date(Date.now() - (outbox.HOLD_MAX_DAYS + 1) * 24 * 60 * 60_000) })
      .where(eq(auditLog.id, row!.id));
    // A background drain may have held it already: wait past the hold time.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + outbox.HOLD_RECHECK_MS + 60_000 });
    await vi.waitFor(
      async () => {
        await outbox.drainWebhookOutbox();
        const [after] = await outboxRows(held.webhookId);
        expect(
          new Date((after!.metadata as { nextAttemptAt: string }).nextAttemptAt).getTime(),
        ).toBeGreaterThan(Date.now());
      },
      { timeout: 5_000 },
    );
    expect(await outboxRows(held.webhookId)).toHaveLength(1);
    const droppedNote = async () =>
      (await deliveryLog(held.webhookId)).some(
        (entry) => (entry.metadata as { error?: string }).error === outbox.HOLD_DROPPED_MESSAGE,
      );
    expect(await droppedNote()).toBe(false);
    // Read as view only: now it is dropped.
    setAccess(held.org.orgId, 'read_only');
    vi.setSystemTime(Date.now() + outbox.HOLD_RECHECK_MS + 60_000);
    await vi.waitFor(
      async () => {
        await outbox.drainWebhookOutbox();
        expect(await outboxRows(held.webhookId)).toHaveLength(0);
      },
      { timeout: 5_000 },
    );
    vi.useRealTimers();
    expect(delivered(item.id)).toBe(false);
    expect(await droppedNote()).toBe(true);
  });

  // F-153: the lock is one minute and a batch can take longer, so a second app instance may take a row
  // over while the first is still waiting for the endpoint.
  it('a worker that ran past its lock does not change a delivery another worker took over', async () => {
    const { org, boardId } = setups.full;
    const owner = await ctxFor(org, 'owner');
    setAccess(org.orgId, 'full');
    vi.resetModules();
    const second = await import('../automations-webhooks-outbox');
    expect(second.drainWebhookOutbox).not.toBe(outbox.drainWebhookOutbox);
    let onCall: (call: number) => Promise<number> = async () => 200;
    let calls = 0;
    const slow = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        void onCall((calls += 1)).then((status) => {
          response.statusCode = status;
          response.end();
        });
      });
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/slow`;
    const { webhook } = await hooks.createWebhook(owner, boardId, { url, events: ['item.created'] });
    const waitFor = async (check: () => Promise<void>) =>
      vi.waitFor(
        async () => {
          await outbox.drainWebhookOutbox();
          await check();
        },
        { timeout: 10_000 },
      );
    const meta = async () => (await outboxRows(webhook.id))[0]?.metadata as { attempts: number } | undefined;
    try {
      let taken: unknown;
      // The first worker's try fails late. By then the second worker has tried and failed too.
      onCall = async (call) => {
        if (call > 1) return 500;
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
        await second.drainWebhookOutbox();
        taken = await meta();
        expect(taken).toMatchObject({ state: 'pending', attempts: 1 });
        // The second worker claims it once more and holds it now.
        await db.execute(
          sql`update ${auditLog} set metadata = ${auditLog.metadata} || '{"state":"sending","attempts":2,"lockedUntil":"2999-01-01T00:00:00.000Z"}'::jsonb where ${auditLog.targetId} = ${webhook.id} and ${auditLog.action} = ${outbox.OUTBOX_ACTION}`,
        );
        taken = await meta();
        return 500;
      };
      await createItem(owner, boardId, { name: 'Taken over' });
      await waitFor(async () => expect(calls).toBe(2));
      expect(await meta()).toEqual(taken);
      vi.useRealTimers();

      // A late success is a fact: the event was delivered, so nobody sends it again.
      onCall = async () => {
        await db.execute(
          sql`update ${auditLog} set metadata = ${auditLog.metadata} || '{"lockedUntil":"2999-01-01T00:00:00.000Z"}'::jsonb where ${auditLog.targetId} = ${webhook.id} and ${auditLog.action} = ${outbox.OUTBOX_ACTION}`,
        );
        return 200;
      };
      await db.execute(
        sql`update ${auditLog} set metadata = ${auditLog.metadata} || '{"lockedUntil":"2000-01-01T00:00:00.000Z"}'::jsonb where ${auditLog.targetId} = ${webhook.id} and ${auditLog.action} = ${outbox.OUTBOX_ACTION}`,
      );
      await waitFor(async () => expect(await outboxRows(webhook.id)).toHaveLength(0));
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
      await hooks.deleteWebhook(owner, webhook.id);
      await new Promise<void>((resolve) => slow.close(() => resolve()));
    }
  });
});
