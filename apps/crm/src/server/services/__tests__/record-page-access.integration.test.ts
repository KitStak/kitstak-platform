/**
 * DYN-19 for the CRM, on the database. An account's page is drawn in the browser from
 * `GET /api/v1/crm/accounts/:id`, so what a person without the right gets is what that route answers: the
 * same "not found" as for an account that does not exist, with no field of the record in it. Only the
 * session is stubbed. Skipped with no database, except in CI.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/server/auth/session';
import * as session from '@/server/auth/session';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();
const SECRET = 'Halvorsen Holdings';

describe.skipIf(!available)('the account page by role (DYN-19)', { timeout: 60_000 }, () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let hidden: string;
  let shared: string;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      { key: 'pages', users: { owner: 'owner', member: 'member', viewer: 'viewer', guest: 'guest' } },
      { key: 'pagesother', users: { stranger: 'owner' } },
    ]);
    org = fixture.orgs.pages!;
    const { createWorkspace } = await import('../workspaces');
    const { createBoard } = await import('../boards');
    const { createItem } = await import('../items');
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
    const account = async (name: string, privacy: 'main' | 'private') => {
      const board = await createBoard(owner, {
        workspaceId: workspace.id,
        name: `Accounts ${privacy}`,
        templateId: 'crm-accounts',
        privacy,
        withSampleData: false,
      });
      return (await createItem(owner, board.id, { name })).id;
    };
    hidden = await account(SECRET, 'private');
    shared = await account('Open Account', 'main');
  }, 120_000);
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  const open = async (who: string, itemId: string, from: TestOrg = org) => {
    const { GET } = await import('@/app/api/v1/crm/accounts/[itemId]/route');
    const identity = { user: { id: from.users[who]!.id }, session: { id: crypto.randomUUID() } };
    vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue(identity as Session);
    const response = await GET(
      new Request(`http://localhost:3100/api/v1/crm/accounts/${itemId}`, {
        headers: { 'x-org-id': from.orgId, origin: 'http://localhost:3100' },
      }),
      { params: Promise.resolve({ itemId }) },
    );
    return { status: response.status, body: await response.text() };
  };

  it('opens the account for its owner, and an open one for a member and a viewer', async () => {
    const mine = await open('owner', hidden);
    expect(mine.status).toBe(200);
    expect(mine.body).toContain(SECRET);
    for (const who of ['member', 'viewer']) expect((await open(who, shared)).status).toBe(200);
  });

  it.each(['member', 'viewer', 'guest'])(
    'answers a %s outside the private board like an account that is not there',
    async (who) => {
      const answer = await open(who, hidden);
      const missing = await open(who, crypto.randomUUID());
      expect(answer.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(answer.body).not.toContain(SECRET);
      const message = (body: string) => (JSON.parse(body) as { error: { message: string } }).error.message;
      expect(message(answer.body)).toBe(message(missing.body));
    },
  );

  it('answers a guest the same on an open board they were not added to', async () => {
    const answer = await open('guest', shared);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toContain('Open Account');
  });

  it('answers the owner of another organization the same', async () => {
    const answer = await open('stranger', hidden, fixture.orgs.pagesother!);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toContain(SECRET);
  });
});
