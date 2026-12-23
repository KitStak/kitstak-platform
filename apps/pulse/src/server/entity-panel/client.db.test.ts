/**
 * The client panel on the real database, with the database guard on (UX-09, T-25): a client of another
 * organization is not found, a person who sees no money is refused, and the Ledger and Projects sections
 * follow each app's own rule for the person. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { clientPanel } from './client';

const ready = await databaseReady();
type Panel = Awaited<ReturnType<typeof clientPanel>>;
const ids = (panel: Panel) => panel.sections.map((s) => s.id);
const section = (panel: Panel, id: string) => panel.sections.find((s) => s.id === id);

describe.skipIf(!ready)('the client panel on the real database', () => {
  let mine: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let supervisor: DomainContext;
  let outsider: DomainContext;
  let client: string;
  let unlinked: string;
  let theirClient: string;
  let ledgerHere = false;
  let projectsHere = false;

  const insert = async (org: TestOrg, text: string, values: unknown[]) =>
    (await org.query<{ id: string }>(text, values))[0]!.id;
  const exists = async (table: string) =>
    (await mine.query<{ ok: boolean }>('select to_regclass($1) is not null as ok', [table]))[0]?.ok === true;

  beforeAll(async () => {
    mine = await createTestOrg('pulse-panel-mine');
    other = await createTestOrg('pulse-panel-other');
    owner = await mine.member('owner', 'Panel Owner');
    viewer = await mine.member('member', 'Panel Viewer');
    supervisor = await mine.member('member', 'Panel Supervisor');
    outsider = await other.member('owner', 'Other Owner');
    const role =
      'insert into pulse.member_roles (org_id, user_id, role, sees_money) values ($1, $2, $3, $4) returning id';
    await insert(mine, role, [mine.orgId, viewer.userId, 'viewer', true]);
    await insert(mine, role, [mine.orgId, supervisor.userId, 'supervisor', false]);
    const customerSql = 'insert into core.customers (org_id, code, name) values ($1, $2, $3) returning id';
    const clientSql =
      'insert into pulse.clients (org_id, code, name, core_customer_id) values ($1, $2, $3, $4) returning id';
    const customer = await insert(mine, customerSql, [mine.orgId, 'PNL', 'Panel Client']);
    const theirs = await insert(other, customerSql, [other.orgId, 'PNL', 'Their Client']);
    client = await insert(mine, clientSql, [mine.orgId, 'PNL', 'Panel Client', customer]);
    unlinked = await insert(mine, clientSql, [mine.orgId, 'SOLO', 'Solo Client', null]);
    theirClient = await insert(other, clientSql, [other.orgId, 'PNL', 'Their Client', theirs]);
    ledgerHere = await exists('ledger.invoices');
    projectsHere = await exists('pm.projects');
    if (projectsHere) {
      const projectSql =
        'insert into pm.projects (org_id, key, name, position, visibility, crm_customer_id, owner_id) values ($1, $2, $3, $4, $5, $6, $7) returning id';
      await insert(mine, projectSql, [mine.orgId, 'OPEN', 'Open work', 'a0', 'org', customer, owner.userId]);
      await insert(mine, projectSql, [
        mine.orgId,
        'PRIV',
        'Private work',
        'a1',
        'private',
        customer,
        owner.userId,
      ]);
    }
  });

  afterAll(async () => {
    await mine?.destroy();
    await other?.destroy();
  });

  it('shows the client and their profit to a person of the organization', async () => {
    const panel = await clientPanel(owner, client);
    expect(panel.subject).toEqual({ kind: 'customer', name: 'Panel Client', code: 'PNL', status: 'Active' });
    expect(ids(panel)).toEqual(expect.arrayContaining(['core.customer.overview', 'pulse.customer.profit']));
    const labels = section(panel, 'pulse.customer.profit')?.content?.facts.map((fact) => fact.label);
    expect(labels).toEqual(expect.arrayContaining(['Period', 'Revenue', 'Cost', 'Profit', 'Open jobs']));
  });

  it('reads the Core role rows once the organization is on Core roles, not the membership', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
    const grant = [mine.orgId, owner.userId];
    try {
      // The membership still says owner, but no Core role is left: no Core section.
      expect(ids(await clientPanel(owner, client))).not.toContain('core.customer.overview');
      await mine.query(
        "insert into core.member_roles (org_id, user_id, app, template) values ($1, $2, 'core', 'core.admin')",
        grant,
      );
      expect(ids(await clientPanel(owner, client))).toContain('core.customer.overview');
    } finally {
      vi.unstubAllEnvs();
      await mine.query(
        "delete from core.member_roles where org_id = $1 and user_id = $2 and app = 'core'",
        grant,
      );
    }
  });

  it('does not find a client of another organization, either way round', async () => {
    await expect(clientPanel(owner, theirClient)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(clientPanel(outsider, client)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(clientPanel(owner, 'not-an-id')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a person who sees no money in Pulse', async () => {
    await expect(clientPanel(supervisor, client)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('shows what the client owes only to a person with a Ledger role', async (test) => {
    if (!ledgerHere) return test.skip();
    const money = section(await clientPanel(owner, client), 'ledger.customer.financials');
    expect(money?.content?.facts).toEqual([
      { label: 'Balance', value: '$0.00' },
      { label: 'Past due', value: '$0.00' },
      { label: 'Open invoices', value: '0' },
    ]);
    expect(money?.actions.map((a) => a.id)).toEqual(['invoice']);
    // A member of the organization has no Ledger role until someone gives them one.
    expect(ids(await clientPanel(viewer, client))).not.toContain('ledger.customer.financials');
  });

  it('lists only the projects each person can see', async (test) => {
    if (!projectsHere) return test.skip();
    const titles = async (ctx: DomainContext) =>
      section(await clientPanel(ctx, client), 'projects.customer.projects')?.content?.rows?.map(
        (row) => row.title,
      );
    expect(await titles(owner)).toEqual(['Open work', 'Private work']);
    expect(await titles(viewer)).toEqual(['Open work']);
  });

  it('shows only what Pulse has for a client with no shared customer', async () => {
    expect(ids(await clientPanel(owner, unlinked))).toEqual([
      'core.customer.overview',
      'pulse.customer.profit',
    ]);
  });
});
