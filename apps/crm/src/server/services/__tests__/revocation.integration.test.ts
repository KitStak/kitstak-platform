/**
 * AZ-23: taking access away works on the very next request (CRM), against the dev Postgres in
 * throwaway orgs. One person, one unchanged session or token, real route handlers. Between calls
 * the test changes only the database. Only the sign in library is replaced (it answers with the
 * same session every time); the membership, role and token resolution is the real one.
 * Skipped when the database is not reachable.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/server/auth/session';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!available)('AZ-23 revocation takes effect on the next request (CRM)', async () => {
  const { and, eq, sql } = await import('drizzle-orm');
  const schema = await import('@/server/db/schema');
  const session = await import('@/server/auth/session');
  const security = await import('../admin-security');
  const { publish } = await import('@/server/realtime/publisher');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { HEARTBEAT_MS } = await import('@/server/realtime/sse');
  const { GET: adminUsers } = await import('@/app/api/v1/admin/users/route');
  const { GET: boards } = await import('@/app/api/v1/boards/route');
  const { GET: stream } = await import('@/app/api/v1/stream/route');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  const context = { params: Promise.resolve({}) };

  const signIn = (userId: string) =>
    vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue({
      user: { id: userId },
      session: { id: crypto.randomUUID(), createdAt: new Date() },
    } as Session);
  const request = (path: string, headers: Record<string, string> = {}) =>
    new Request(`http://localhost:3100${path}`, { headers: { 'x-org-id': org.orgId, ...headers } });
  const setRole = async (userKey: string, role: string) => {
    const { db } = await ctxFor(org, userKey);
    await db
      .update(schema.member)
      .set({ role })
      .where(
        and(eq(schema.member.organizationId, org.orgId), eq(schema.member.userId, org.users[userKey]!.id)),
      );
  };
  const removeMember = async (userKey: string) => {
    const { db } = await ctxFor(org, userKey);
    await db
      .delete(schema.member)
      .where(
        and(eq(schema.member.organizationId, org.orgId), eq(schema.member.userId, org.users[userKey]!.id)),
      );
  };

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      {
        key: 'revoke',
        users: {
          owner: 'owner',
          lowered: 'admin',
          switchedOff: 'admin',
          removed: 'admin',
          tokenOwner: 'member',
          watcher: 'member',
          streamOff: 'member',
          streamRevoked: 'member',
        },
      },
    ]);
    org = fixture.orgs.revoke as TestOrg;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  describe('a browser session on a real route (GET /api/v1/admin/users)', () => {
    const call = async () => (await adminUsers(request('/api/v1/admin/users'), context)).status;

    it('a lowered role is refused with 403 on the next call', async () => {
      signIn(org.users.lowered!.id);
      expect(await call()).toBe(200);
      await setRole('lowered', 'member');
      expect(await call()).toBe(403);
    });

    it('a deactivated member is refused with 404 on the next call', async () => {
      signIn(org.users.switchedOff!.id);
      expect(await call()).toBe(200);
      await setRole('switchedOff', 'deactivated:admin');
      expect(await call()).toBe(404);
    });

    it('a deleted member row is refused with 404 on the next call', async () => {
      signIn(org.users.removed!.id);
      expect(await call()).toBe(200);
      await removeMember('removed');
      expect(await call()).toBe(404);
    });
  });

  it('R2: a ks_live token stops with 401 as soon as its owner has a sign in block', async () => {
    const owner = await ctxFor(org, 'tokenOwner');
    const created = await security.createApiToken(owner, {
      name: 'Revocation',
      scopes: ['boards:read'],
      expiresInDays: 30,
    });
    const call = async () =>
      (
        await boards(
          new Request('http://localhost:3100/api/v1/boards', {
            headers: { authorization: `Bearer ${created.token}` },
          }),
          context,
        )
      ).status;
    expect(await call()).toBe(200);
    await owner.db.execute(
      sql`INSERT INTO core.sign_in_blocks (user_id, reason) VALUES (${owner.userId}, 'deactivated')`,
    );
    expect(await call()).toBe(401);
    // The block is the only thing that changed: lifting it brings the same token back.
    await owner.db.execute(sql`DELETE FROM core.sign_in_blocks WHERE user_id = ${owner.userId}`);
    expect(await call()).toBe(200);
  });

  describe('R3: the IP allow list (F-157)', () => {
    const KEPT = '203.0.113.9';
    const REMOVED = '198.51.100.7';
    /** Writes the settings the way another server process would: this one is not told. */
    const saveElsewhere = async (settings: { ipAllowListEnabled: boolean; ipAllowList: string[] }) => {
      const owner = await ctxFor(org, 'owner');
      await owner.db
        .update(schema.organization)
        .set({ metadata: JSON.stringify({ kitstak: { settings, profiles: {} } }) })
        .where(eq(schema.organization.id, org.orgId));
    };
    const boardsFrom = async (ip: string) =>
      (await boards(request('/api/v1/boards', { 'x-forwarded-for': ip }), context)).status;

    afterEach(async () => {
      await saveElsewhere({ ipAllowListEnabled: false, ipAllowList: [] });
    });

    it('refuses an address on the next request after another process takes it off the list', async () => {
      signIn(org.users.owner!.id);
      await saveElsewhere({ ipAllowListEnabled: true, ipAllowList: [KEPT, REMOVED] });
      expect(await boardsFrom(REMOVED)).toBe(200);
      await saveElsewhere({ ipAllowListEnabled: true, ipAllowList: [KEPT] });
      expect(await boardsFrom(REMOVED)).toBe(403);
      expect(await boardsFrom(KEPT)).toBe(200);
    });

    it('enforces the list on the next request after another process switches it on or off', async () => {
      signIn(org.users.owner!.id);
      expect(await boardsFrom(REMOVED)).toBe(200);
      await saveElsewhere({ ipAllowListEnabled: true, ipAllowList: [KEPT] });
      expect(await boardsFrom(REMOVED)).toBe(403);
      await saveElsewhere({ ipAllowListEnabled: false, ipAllowList: [KEPT] });
      expect(await boardsFrom(REMOVED)).toBe(200);
    });
  });

  describe('R1: an open event stream (GET /api/v1/stream)', () => {
    /** Opens the real stream route and reads it; `closed` settles when the server ends it. */
    const openStream = async (userKey: string, path: string) => {
      signIn(org.users[userKey]!.id);
      const abort = new AbortController();
      const response = await stream(
        new Request(`http://localhost:3100${path}`, {
          headers: { 'x-org-id': org.orgId },
          signal: abort.signal,
        }),
        context,
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const frames: string[] = [];
      let ended = false;
      const closed = (async () => {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          frames.push(decoder.decode(chunk.value));
        }
        ended = true;
      })();
      return { frames, closed, abort, isEnded: () => ended };
    };
    /** One heartbeat, then time for the check's real database reads to come back. */
    const heartbeat = async (settled: () => boolean) => {
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
      await vi.waitFor(() => expect(settled()).toBe(true), { timeout: 10_000, interval: 20 });
    };
    const fakeHeartbeat = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    it('stays open for a member in good standing, and closes at the next heartbeat once they are deactivated', async () => {
      fakeHeartbeat();
      const open = await openStream('streamOff', '/api/v1/stream');
      await heartbeat(() => open.frames.filter((frame) => frame.includes('heartbeat')).length === 1);
      // Give the passing check time to finish: the stream must still be open after it.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(open.isEnded()).toBe(false);

      await setRole('streamOff', 'deactivated:member');
      await heartbeat(() => open.isEnded());
      await open.closed;
      // The same session cannot simply reconnect.
      expect((await stream(request('/api/v1/stream'), context)).status).toBe(404);
    });

    it('delivers nothing published after the subscriber is deactivated, with no heartbeat in between', async () => {
      // The heartbeat is frozen and never advanced: only an event can make the stream check.
      fakeHeartbeat();
      const open = await openStream('streamRevoked', '/api/v1/stream');
      const owner = await ctxFor(org, 'owner');
      const received = (id: string) => open.frames.some((frame) => frame.includes(id));
      const announce = (id: string) =>
        publish(owner.db, { type: 'workspace.changed', orgId: org.orgId, ids: [id] });

      // In good standing: a published event arrives. The first ones may be published before the
      // listener is connected, so keep publishing until one comes through.
      const before = crypto.randomUUID();
      await vi.waitFor(
        async () => {
          await announce(before);
          await new Promise((resolve) => setTimeout(resolve, 200));
          expect(received(before)).toBe(true);
        },
        { timeout: 20_000, interval: 50 },
      );
      expect(open.isEnded()).toBe(false);

      // Deactivated, then an event is published. It must never reach the subscriber: the stream
      // ends on that event, not at a heartbeat.
      await setRole('streamRevoked', 'deactivated:member');
      const after = crypto.randomUUID();
      await announce(after);
      await vi.waitFor(() => expect(open.isEnded()).toBe(true), { timeout: 20_000, interval: 20 });
      await open.closed;
      expect(received(after)).toBe(false);
      expect(open.frames.some((frame) => frame.includes('heartbeat'))).toBe(false);
      expect((await stream(request('/api/v1/stream'), context)).status).toBe(404);
    });

    it('closes at the next heartbeat once the board is no longer visible to the subscriber', async () => {
      const owner = await ctxFor(org, 'owner');
      const workspace = await createWorkspace(owner, { name: 'Revocation', color: 'blue', kind: 'open' });
      const board = await createBoard(owner, {
        workspaceId: workspace.id,
        name: 'Watched board',
        privacy: 'main',
        withSampleData: false,
        empty: true,
      });
      fakeHeartbeat();
      const path = `/api/v1/stream?boardId=${board.id}`;
      const open = await openStream('watcher', path);
      await heartbeat(() => open.frames.filter((frame) => frame.includes('heartbeat')).length === 1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(open.isEnded()).toBe(false);

      // The board goes private and the watcher is not one of its members.
      await owner.db.update(schema.boards).set({ privacy: 'private' }).where(eq(schema.boards.id, board.id));
      await heartbeat(() => open.isEnded());
      await open.closed;
      expect((await stream(request(path), context)).status).toBe(404);
    });
  });
});
