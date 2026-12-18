/**
 * Public board form answers by access level (architecture decisions LC-7 and LC-2, owner review
 * OR-46 and OR-73, docs/architecture/SUBSCRIPTION_LIFECYCLE.md section 5.1), against the dev
 * Postgres. An answer is an outside person's act: at full access it is stored and sets off
 * automations and webhooks as before; while the CRM is view only it is stored but nothing it would
 * set off runs; when the CRM is not in the plan, or its access cannot be read, it is refused.
 * Throwaway org, removed afterwards. Skipped with no database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const access = vi.hoisted(() => ({ orgCrmAccess: vi.fn() }));
const engine = vi.hoisted(() => ({ handleItemEvents: vi.fn() }));
const outbox = vi.hoisted(() => ({ enqueueWebhookEvents: vi.fn() }));

vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgCrmAccess: access.orgCrmAccess,
}));
vi.mock('@/server/automations-engine/engine', async (original) => ({
  ...(await original<typeof import('@/server/automations-engine/engine')>()),
  handleItemEvents: engine.handleItemEvents,
}));
vi.mock('@/server/services/automations-webhooks-outbox', async (original) => ({
  ...(await original<typeof import('@/server/services/automations-webhooks-outbox')>()),
  enqueueWebhookEvents: outbox.enqueueWebhookEvents,
}));

const available = await databaseAvailable();

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

describe.skipIf(!available)('public board form answers by access level (integration)', async () => {
  const { db } = await import('@/server/db');
  const { items, views } = await import('@/server/db/schema');
  const { and, eq, isNull } = await import('drizzle-orm');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { createView } = await import('../views');
  const { setFormPublished, submitPublicForm, issueRenderToken } = await import('../board-views-forms');

  const { GET, POST } = await import('@/app/api/v1/public-forms/[token]/route');

  function requestForm(method: 'GET' | 'POST', link = token, website?: string) {
    const origin = 'http://localhost:3100';
    const request = new Request(origin + '/api/v1/public-forms/' + link, {
      method,
      headers: { origin, 'content-type': 'application/json' },
      body:
        method === 'GET'
          ? undefined
          : JSON.stringify({
              answers: { name: 'Locked lead' },
              website,
              renderToken: issueRenderToken(link, Date.now() - 5_000),
            }),
    });
    return (method === 'GET' ? GET : POST)(request, { params: Promise.resolve({ token: link }) });
  }

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let boardId: string;
  let viewId: string;
  let token: string;

  const itemsNamed = (name: string) =>
    db
      .select({ id: items.id })
      .from(items)
      .where(
        and(
          eq(items.orgId, org.orgId),
          eq(items.boardId, boardId),
          eq(items.name, name),
          isNull(items.deletedAt),
        ),
      );
  const responseCount = async () => {
    const [row] = await db.select({ config: views.config }).from(views).where(eq(views.id, viewId));
    return ((row?.config as { form?: { responseCount?: number } }).form?.responseCount ?? 0) as number;
  };

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([{ key: 'publicform', users: { owner: 'owner' } }]);
    org = fixture.orgs.publicform as TestOrg;
    const owner = await ctxFor(org, 'owner');
    const workspace = await createWorkspace(owner, { name: 'Intake', color: 'blue', kind: 'open' });
    boardId = (
      await createBoard(owner, {
        workspaceId: workspace.id,
        name: 'Leads',
        templateId: 'crm-deals',
        privacy: 'main',
        withSampleData: false,
      })
    ).id;
    viewId = (
      await createView(owner, boardId, { type: 'form', name: 'Contact us', config: {}, personal: false })
    ).id;
    const published = await setFormPublished(owner, viewId, true);
    token = (published.config as { form: { token: string } }).form.token;
  });

  beforeEach(() => {
    engine.handleItemEvents.mockReset().mockResolvedValue(undefined);
    outbox.enqueueWebhookEvents.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  it('at full access stores the answer and sets off automations and webhooks', async () => {
    access.orgCrmAccess.mockResolvedValue('full');
    const before = await responseCount();
    await expect(submitPublicForm(token, { answers: { name: 'Full access lead' } })).resolves.toEqual({
      accepted: true,
    });
    expect(await itemsNamed('Full access lead')).toHaveLength(1);
    expect(await responseCount()).toBe(before + 1);
    expect(engine.handleItemEvents).toHaveBeenCalledTimes(1);
    expect(engine.handleItemEvents.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ type: 'item_created', boardId }),
    ]);
    expect(outbox.enqueueWebhookEvents).toHaveBeenCalledTimes(1);
  });

  it('while view only stores the answer and runs no automation and no webhook', async () => {
    access.orgCrmAccess.mockResolvedValue('read_only');
    const before = await responseCount();
    await expect(submitPublicForm(token, { answers: { name: 'View only lead' } })).resolves.toEqual({
      accepted: true,
    });
    expect(await itemsNamed('View only lead')).toHaveLength(1);
    expect(await responseCount()).toBe(before + 1);
    expect(engine.handleItemEvents).not.toHaveBeenCalled();
    expect(outbox.enqueueWebhookEvents).not.toHaveBeenCalled();
  });

  it('when the CRM is not in the plan refuses the answer with a plain message and stores nothing', async () => {
    access.orgCrmAccess.mockResolvedValue('locked');
    const before = await responseCount();
    const refusal = await submitPublicForm(token, { answers: { name: 'Locked lead' } }).catch(
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({
      status: 402,
      code: 'entitlement.missing',
      message: 'This form is not accepting responses right now',
    });
    expect((refusal as Error).message).not.toMatch(/[\u2013\u2014]|--/);
    expect(await itemsNamed('Locked lead')).toHaveLength(0);
    expect(await responseCount()).toBe(before);
    expect(engine.handleItemEvents).not.toHaveBeenCalled();
    expect(outbox.enqueueWebhookEvents).not.toHaveBeenCalled();
  });

  it('refuses locked public API reads and answers without returning form details', async () => {
    access.orgCrmAccess.mockResolvedValue('locked');
    const before = await responseCount();
    for (const method of ['GET', 'POST'] as const) {
      const response = await requestForm(method);
      expect(response.status).toBe(402);
      expect(await response.json()).toEqual({
        ok: false,
        error: {
          code: 'entitlement.missing',
          module: 'crm',
          message: 'This form is not accepting responses right now',
          details: { reason: 'plan' },
        },
      });
    }
    expect(await responseCount()).toBe(before);
    expect(await itemsNamed('Locked lead')).toHaveLength(0);
    expect((await requestForm('GET', 'unknown')).status).toBe(404);
    access.orgCrmAccess.mockResolvedValue('read_only');
    expect((await requestForm('GET')).status).toBe(200);
  });

  it('keeps the honeypot response independent of the plan and still rejects unknown links', async () => {
    access.orgCrmAccess.mockResolvedValue('locked');
    const before = await responseCount();
    const response = await requestForm('POST', token, 'ignored');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { accepted: true } });
    expect((await requestForm('POST', 'unknown', 'ignored')).status).toBe(404);
    expect(await responseCount()).toBe(before);
    expect(await itemsNamed('Locked lead')).toHaveLength(0);
    expect(engine.handleItemEvents).not.toHaveBeenCalled();
    expect(outbox.enqueueWebhookEvents).not.toHaveBeenCalled();
  });

  it('refuses the answer and stores nothing when the access read fails', async () => {
    access.orgCrmAccess.mockRejectedValue(new Error('billing read failed'));
    const before = await responseCount();
    await expect(submitPublicForm(token, { answers: { name: 'Unread access lead' } })).rejects.toThrow(
      'billing read failed',
    );
    expect(await itemsNamed('Unread access lead')).toHaveLength(0);
    expect(await responseCount()).toBe(before);
    expect(engine.handleItemEvents).not.toHaveBeenCalled();
    expect(outbox.enqueueWebhookEvents).not.toHaveBeenCalled();
  });
});
