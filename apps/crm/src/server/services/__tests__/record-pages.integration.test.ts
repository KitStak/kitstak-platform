/**
 * DYN-19 for the CRM, on the database: every page with a record in its address. The pages of a workspace
 * hand the browser the id only, and the screen then reads the record from `/api/v1`. So for each page the
 * table lists the routes its screen reads, and each one is asked by every role. The session is the only
 * thing stubbed: the page, the route, the role and the read are the real ones. Skipped with no database,
 * except in CI.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidElement, type ReactNode } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/server/auth/session';
import * as session from '@/server/auth/session';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../app');
const PAGES = '(app)/[orgSlug]/(pages)';
const WORKSPACE = '(app)/[orgSlug]/(workspace)/workspaces/[workspaceId]';

const SECRET = {
  workspace: 'Harbor deals room',
  board: 'Quiet accounts',
  account: 'Halvorsen Holdings',
  contact: 'Ines Halvorsen',
  automation: 'Tell Olive about Halvorsen',
  dashboard: 'Harbor forecast',
  widget: 'Halvorsen pipeline',
};

const INSIDE = ['owner', 'added'] as const;
const OUTSIDE = ['member', 'viewer', 'guest', 'stranger'] as const;
type Person = (typeof INSIDE)[number] | (typeof OUTSIDE)[number];

interface Read {
  /** The folder of the route under `/api/v1`. */
  readonly route: string;
  /** Values of the record it answers with, so the check cannot pass on an empty answer. */
  readonly sends: readonly string[];
  /** Asks with POST and this body. */
  readonly body?: () => unknown;
  /** Who may ask, when it is not everyone who can open the record. */
  readonly only?: readonly Person[];
}
interface RecordPage {
  /** The name of the id in the address. */
  readonly param: string;
  readonly id: () => string;
  readonly reads: readonly Read[];
}

const made: Record<string, string> = {};
const widget = () => ({
  type: 'number' as const,
  title: SECRET.widget,
  config: { aggregate: 'count' as const },
});

/** Pages of a workspace. The right: the read permission of the route, and being in the record's board or workspace. */
const RECORD_PAGES: Readonly<Record<string, RecordPage>> = {
  [`${PAGES}/boards/[boardId]/page.tsx`]: {
    param: 'boardId',
    id: () => made.board!,
    reads: [
      { route: 'boards/[boardId]/full', sends: [SECRET.board, SECRET.account] },
      { route: 'boards/[boardId]/activity', sends: [SECRET.account] },
      { route: 'boards/[boardId]/files', sends: [] },
    ],
  },
  [`${PAGES}/boards/[boardId]/automations/page.tsx`]: {
    param: 'boardId',
    id: () => made.board!,
    reads: [
      { route: 'boards/[boardId]/full', sends: [SECRET.board] },
      { route: 'boards/[boardId]/automations', sends: [SECRET.automation] },
      { route: 'automation-center/boards/[boardId]/runs', sends: [] },
      { route: 'automation-center/boards/[boardId]/webhooks', sends: [], only: ['owner'] },
    ],
  },
  [`${PAGES}/crm/accounts/[itemId]/page.tsx`]: {
    param: 'itemId',
    id: () => made.account!,
    reads: [
      { route: 'crm/accounts/[itemId]', sends: [SECRET.account] },
      { route: 'crm/items/[itemId]/wms-activity', sends: [] },
      { route: 'crm/accounts/[itemId]/wms-link', sends: [] },
    ],
  },
  [`${PAGES}/crm/contacts/[itemId]/page.tsx`]: {
    param: 'itemId',
    id: () => made.contact!,
    reads: [{ route: 'crm/contacts/[itemId]', sends: [SECRET.contact] }],
  },
  [`${PAGES}/dashboards/[dashboardId]/page.tsx`]: {
    param: 'dashboardId',
    id: () => made.dashboard!,
    reads: [
      { route: 'dashboards/[dashboardId]', sends: [SECRET.dashboard, SECRET.widget] },
      {
        route: 'dashboard-data/[dashboardId]/query',
        sends: [],
        body: () => ({ widget: widget(), filters: {} }),
      },
    ],
  },
  [`${WORKSPACE}/page.tsx`]: {
    param: 'workspaceId',
    id: () => made.workspace!,
    reads: [{ route: 'workspaces/[workspaceId]/tree', sends: [SECRET.workspace, SECRET.dashboard] }],
  },
};

/** Pages that do not read a record of a workspace by role. Each one has its own test below, or a reason. */
const OWN_TEST = {
  invite: '(auth)/welcome/invite/[invitationId]/page.tsx',
  form: 'forms/[token]/page.tsx',
  devTable: 'dev/board-table/[boardId]/page.tsx',
  devViews: 'dev/views/[boardId]/page.tsx',
} as const;
const REASONS: Readonly<Record<string, string>> = {
  '(app)/[orgSlug]/[...missing]/page.tsx': 'Any unknown address: it reads nothing and always answers 404.',
};

/** Every page with a value in its address besides the organization, read from the folder. */
const pagesWithAddress = () =>
  readdirSync(APP, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\[[^\]]+\].*\/page\.tsx$/.test(file.replace('[orgSlug]', 'org')))
    .sort();

const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

/** Opens the page in `file` as Next does, and returns every value it hands to the browser. */
async function openPage(file: string, params: Readonly<Record<string, string>>) {
  const { default: Page } = (await import(/* @vite-ignore */ join(APP, file))) as {
    default: (props: unknown) => ReactNode | Promise<ReactNode>;
  };
  const node = await Page({
    children: 'inside',
    params: Promise.resolve(params),
    searchParams: Promise.resolve({}),
  });
  return JSON.stringify(node, function (this: unknown, key: string, value: unknown) {
    // The component itself is code. What it is given is what is sent.
    return key === 'type' && isValidElement(this) ? undefined : value;
  });
}

describe('CRM pages with a record in the address (DYN-19)', () => {
  it('are all in the table, have a test of their own, or have a reason', () => {
    expect(pagesWithAddress()).toEqual(
      [...Object.keys(RECORD_PAGES), ...Object.values(OWN_TEST), ...Object.keys(REASONS)].sort(),
    );
  });

  it('answer an address that is not a page as missing', async () => {
    for (const file of Object.keys(REASONS))
      await expect(openPage(file, { orgSlug: 'any' })).rejects.toMatchObject(notFound);
  });
});

describe.skipIf(!available)('CRM record pages by role (DYN-19)', { timeout: 60_000 }, () => {
  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let formToken: string;
  let formView: string;

  const homeOf = (who: Person) => (who === 'stranger' ? fixture.orgs.recordpagesother! : org);
  const identity = async (who: Person) => {
    const { db } = await import('@/server/db');
    const { user } = await import('@/server/db/schema');
    const { eq } = await import('drizzle-orm');
    const [row] = await db
      .select()
      .from(user)
      .where(eq(user.id, homeOf(who).users[who]!.id));
    return { user: row!, session: { id: randomUUID() } } as unknown as Session;
  };

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      {
        key: 'recordpages',
        users: { owner: 'owner', added: 'member', member: 'member', viewer: 'viewer', guest: 'guest' },
      },
      { key: 'recordpagesother', users: { stranger: 'owner' } },
    ]);
    org = fixture.orgs.recordpages!;
    const { createWorkspace, setWorkspaceMembers } = await import('../workspaces');
    const { createBoard, setBoardMembers } = await import('../boards');
    const { createItem } = await import('../items');
    const { createView } = await import('../views');
    const { setFormPublished } = await import('../board-views-forms');
    const { createAutomation } = await import('../automations');
    const { addWidget, createDashboard } = await import('../dashboards');
    const owner = await ctxFor(org, 'owner');
    const added = org.users.added!.id;

    const workspace = await createWorkspace(owner, { name: SECRET.workspace, color: 'blue', kind: 'closed' });
    await setWorkspaceMembers(owner, workspace.id, [owner.userId, added]);
    const board = async (name: string, templateId: string) => {
      const { id } = await createBoard(owner, {
        workspaceId: workspace.id,
        name,
        templateId,
        privacy: 'private',
        withSampleData: false,
      });
      await setBoardMembers(owner, id, {
        members: [
          { userId: owner.userId, role: 'owner' },
          { userId: added, role: 'editor' },
        ],
      });
      return id;
    };
    made.workspace = workspace.id;
    made.board = await board(SECRET.board, 'crm-accounts');
    made.account = (await createItem(owner, made.board, { name: SECRET.account })).id;
    const contacts = await board('Quiet contacts', 'crm-contacts');
    made.contact = (await createItem(owner, contacts, { name: SECRET.contact })).id;
    await createAutomation(owner, made.board, {
      name: SECRET.automation,
      enabled: true,
      trigger: { type: 'item_created', config: {} },
      conditions: [],
      actions: [{ type: 'notify', config: { userIds: [owner.userId], message: '{name}' } }],
    });
    const dashboard = await createDashboard(owner, {
      name: SECRET.dashboard,
      workspaceId: workspace.id,
      boardIds: [made.board],
    });
    made.dashboard = dashboard.id;
    await addWidget(owner, dashboard.id, { ...widget(), x: 0, y: 0, w: 6, h: 4 });
    formView = (
      await createView(owner, made.board, {
        type: 'form',
        name: 'Harbor intake',
        config: {},
        personal: false,
      })
    ).id;
    const published = await setFormPublished(owner, formView, true);
    formToken = (published.config as { form: { token: string } }).form.token;
  }, 120_000);
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', '');
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  const ask = async (who: Person, read: Read, param: string, id: string) => {
    const handlers = (await import(/* @vite-ignore */ join(APP, 'api/v1', read.route, 'route.ts'))) as Record<
      'GET' | 'POST',
      (request: Request, context: unknown) => Promise<Response>
    >;
    vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue(await identity(who));
    const method = read.body ? 'POST' : 'GET';
    const origin = 'http://localhost:3100';
    const response = await handlers[method](
      new Request(`${origin}/api/v1/${read.route.replace(`[${param}]`, id)}`, {
        method,
        headers: { 'x-org-id': homeOf(who).orgId, origin, 'content-type': 'application/json' },
        body: read.body ? JSON.stringify(read.body()) : undefined,
      }),
      { params: Promise.resolve({ [param]: id }) },
    );
    const text = await response.text();
    const { error } = JSON.parse(text) as { error?: { code?: string; message: string } };
    return { status: response.status, text, error: error && { code: error.code, message: error.message } };
  };

  describe.each(Object.entries(RECORD_PAGES))('%s', (file, page) => {
    it('hands the browser the id and nothing of the record', async () => {
      const sent = await openPage(file, { orgSlug: 'any', [page.param]: page.id() });
      expect(sent).toContain(page.id());
      for (const value of Object.values(SECRET)) expect(sent).not.toContain(value);
    });

    describe.each(page.reads.map((read) => [read.route, read] as const))('reads %s', (_route, read) => {
      const opens = read.only ?? INSIDE;
      it.each(opens)('which answers the %s', async (who) => {
        const answer = await ask(who, read, page.param, page.id());
        expect(answer.status).toBe(200);
        for (const value of read.sends) expect(answer.text).toContain(value);
      });

      it.each([...INSIDE, ...OUTSIDE].filter((who) => !opens.includes(who)))(
        'which answers the %s like a record that is not there',
        async (who) => {
          const answer = await ask(who, read, page.param, page.id());
          expect([403, 404]).toContain(answer.status);
          for (const value of Object.values(SECRET)) expect(answer.text).not.toContain(value);
          const missing = await ask(who, read, page.param, randomUUID());
          expect({ status: answer.status, error: answer.error }).toEqual({
            status: missing.status,
            error: missing.error,
          });
        },
      );

      it('which answers a missing record with not found', async () => {
        for (const who of opens) expect((await ask(who, read, page.param, randomUUID())).status).toBe(404);
      });
    });
  });

  it.each(Object.entries(RECORD_PAGES).filter(([file]) => !file.startsWith(WORKSPACE)))(
    '%s answers an address that is not an id as missing',
    async (file, page) => {
      await expect(openPage(file, { orgSlug: 'any', [page.param]: 'nope' })).rejects.toMatchObject(notFound);
    },
  );

  it('the workspace page is behind a check on the server that answers 404', async () => {
    const { findOrgMembership } = session;
    const layout = async (who: Person, workspaceId: string) => {
      const signedIn = await identity(who);
      const membership = await findOrgMembership(signedIn.user.id, homeOf(who).orgId);
      vi.spyOn(session, 'getPageOrgMembership').mockResolvedValue({
        session: signedIn,
        membership: membership!,
      });
      return openPage(`${WORKSPACE}/layout.tsx`, { orgSlug: 'any', workspaceId });
    };
    for (const who of INSIDE) expect(await layout(who, made.workspace!)).toBe('"inside"');
    for (const who of OUTSIDE)
      await expect(layout(who, made.workspace!), who).rejects.toMatchObject(notFound);
    for (const id of [randomUUID(), 'nope'])
      await expect(layout('owner', id)).rejects.toMatchObject(notFound);
  });

  it.each([OWN_TEST.devTable, OWN_TEST.devViews])(
    '%s sends the id only, answers another organization 404, and is off in production',
    async (file) => {
      const open = async (who: Person, boardId: string) => {
        vi.spyOn(session, 'getSession').mockResolvedValue(await identity(who));
        return openPage(file, { boardId });
      };
      const sent = await open('owner', made.board!);
      expect(sent).toContain(made.board!);
      for (const value of Object.values(SECRET)) expect(sent).not.toContain(value);
      await expect(open('stranger', made.board!)).rejects.toMatchObject(notFound);
      for (const id of [randomUUID(), 'nope'])
        await expect(open('owner', id)).rejects.toMatchObject(notFound);
      vi.stubEnv('NODE_ENV', 'production');
      try {
        await expect(open('owner', made.board!)).rejects.toMatchObject(notFound);
      } finally {
        vi.stubEnv('NODE_ENV', 'test');
      }
    },
  );

  it(`${OWN_TEST.invite} names the organization to the person invited only`, async () => {
    const { db } = await import('@/server/db');
    const { invitation, organization } = await import('@/server/db/schema');
    const { eq } = await import('drizzle-orm');
    const [home] = await db.select().from(organization).where(eq(organization.id, org.orgId));
    const invited = await identity('stranger');
    const [invite] = await db
      .insert(invitation)
      .values({
        organizationId: org.orgId,
        email: invited.user.email,
        role: 'member',
        status: 'pending',
        inviterId: org.users.owner!.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      } as typeof invitation.$inferInsert)
      .returning();
    const open = async (signedIn: Session, id: string) => {
      vi.spyOn(session, 'getSession').mockResolvedValue(signedIn);
      return openPage(OWN_TEST.invite, { invitationId: id });
    };
    expect(await open(invited, invite!.id)).toContain(home!.name);
    const other = { ...invited, user: { ...invited.user, id: randomUUID(), email: 'other@test.example' } };
    const refused = await open(other, invite!.id);
    for (const value of [home!.name, home!.slug, invited.user.email, 'owner recordpages'])
      expect(refused).not.toContain(value);
    for (const id of [randomUUID(), 'nope']) expect(await open(invited, id)).toContain('"state":"invalid"');
  });

  it(`${OWN_TEST.form} opens a published form with its link only`, async () => {
    const { setFormPublished } = await import('../board-views-forms');
    const missing = await openPage(OWN_TEST.form, { token: 'a'.repeat(40) });
    expect(missing).toContain('"form":null');
    expect(await openPage(OWN_TEST.form, { token: 'nope' })).toContain('"form":null');
    const sent = await openPage(OWN_TEST.form, { token: formToken });
    expect(sent).toContain('"questions":[{');
    // The form asks questions. It does not send the records of the board behind it.
    for (const value of [SECRET.account, SECRET.workspace]) expect(sent).not.toContain(value);
    await setFormPublished(await ctxFor(org, 'owner'), formView, false);
    expect(await openPage(OWN_TEST.form, { token: formToken })).toContain('"form":null');
  });
});
