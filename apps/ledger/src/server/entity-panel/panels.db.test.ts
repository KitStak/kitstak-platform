/**
 * The customer and vendor panels on the real database, with the database guard on (UX-09, T-25): a record of
 * another organization is not found, a person without the right is refused before anything is read, and the
 * Projects section follows the visibility rule of Projects for each person. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ledgerAccessFor, setMemberRole } from '@/server/domain/access';
import type { DomainContext } from '@/server/domain/_shared';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { customerPanel, vendorPanel } from './panels';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

const ids = (panel: { sections: readonly { id: string }[] }) => panel.sections.map((s) => s.id);

describe.skipIf(!ready)('entity panels in Ledger on the real database', () => {
  let mine: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let outsider: DomainContext;
  let noRole: DomainContext;
  let customer: string;
  let vendor: string;
  let theirCustomer: string;
  let theirVendor: string;
  let projectsHere = false;
  let pulseHere = false;

  const insert = async (org: TestOrg, text: string, values: unknown[]) =>
    (await org.query<{ id: string }>(text, values))[0]!.id;
  const panelFor = async (ctx: DomainContext, id: string) =>
    customerPanel(ctx, await ledgerAccessFor(ctx), id);

  beforeAll(async () => {
    mine = await createTestOrg('panel mine');
    other = await createTestOrg('panel other');
    owner = await mine.member('owner', 'Panel Owner');
    viewer = await mine.member('member', 'Panel Viewer');
    noRole = await mine.member('member', 'No Ledger Role');
    outsider = await other.member('owner', 'Other Owner');
    await ensureLedgerSetup(mine.orgId);
    await ensureLedgerSetup(other.orgId);
    await setMemberRole(owner, viewer.userId, 'viewer');
    await setMemberRole(owner, noRole.userId, 'none');
    const customerSql =
      "insert into core.customers (org_id, code, name, contact_name) values ($1, $2, $3, 'Maya Chen') returning id";
    const vendorSql =
      "insert into core.vendors (org_id, name, kinds) values ($1, $2, '{supplier}') returning id";
    customer = await insert(mine, customerSql, [mine.orgId, 'PNL-1', 'Panel Customer']);
    vendor = await insert(mine, vendorSql, [mine.orgId, 'Panel Vendor']);
    theirCustomer = await insert(other, customerSql, [other.orgId, 'PNL-1', 'Their Customer']);
    theirVendor = await insert(other, vendorSql, [other.orgId, 'Their Vendor']);
    const [pm] = await mine.query<{ ok: boolean }>("select to_regclass('pm.projects') is not null as ok");
    projectsHere = pm?.ok === true;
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
      // The same customer id never matches a project of another organization.
      await insert(other, projectSql, [
        other.orgId,
        'THEIRS',
        'Their work',
        'a0',
        'org',
        theirCustomer,
        outsider.userId,
      ]);
    }
    const [pulse] = await mine.query<{ ok: boolean }>(
      "select to_regclass('pulse.clients') is not null as ok",
    );
    pulseHere = pulse?.ok === true;
    if (pulseHere)
      await mine.query(
        "insert into pulse.clients (org_id, code, name, core_customer_id) values ($1, 'PNL', 'Panel Customer', $2)",
        [mine.orgId, customer],
      );
  });

  afterAll(async () => {
    await mine?.destroy();
    await other?.destroy();
  });

  it('shows the customer to a person of the organization, with Ledger money read by the guarded role', async () => {
    const panel = await panelFor(owner, customer);
    expect(panel.subject).toEqual({
      kind: 'customer',
      name: 'Panel Customer',
      code: 'PNL-1',
      status: 'Active',
    });
    expect(ids(panel)).toEqual(
      expect.arrayContaining(['core.customer.overview', 'ledger.customer.financials']),
    );
    const money = panel.sections.find((s) => s.id === 'ledger.customer.financials');
    expect(money?.content?.facts).toEqual([
      { label: 'Owes you', value: '$0.00' },
      { label: 'Past due', value: '$0.00' },
      { label: 'Open invoices', value: '0' },
    ]);
    expect(money?.actions.map((a) => a.id)).toEqual(['invoice']);
    // No bridge read exists for the CRM or the warehouse.
    expect(ids(panel)).not.toContain('crm.customer.relationship');
    expect(ids(panel)).not.toContain('wms.customer.warehouse');
  });

  it('reads the Core role rows once the organization is on Core roles, not the membership', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
    const grant = [mine.orgId, owner.userId];
    try {
      // The membership still says owner, but no Core role is left: no Core section.
      expect(ids(await panelFor(owner, customer))).not.toContain('core.customer.overview');
      await mine.query(
        "insert into core.member_roles (org_id, user_id, app, template) values ($1, $2, 'core', 'core.admin')",
        grant,
      );
      expect(ids(await panelFor(owner, customer))).toContain('core.customer.overview');
    } finally {
      vi.unstubAllEnvs();
      await mine.query(
        "delete from core.member_roles where org_id = $1 and user_id = $2 and app = 'core'",
        grant,
      );
    }
  });

  it('shows Profit to a person whose custom Pulse role reads money, on Core roles', async (test) => {
    if (!pulseHere) return test.skip();
    const [role] = await mine.query<{ id: string }>(
      "insert into core.roles (org_id, app, label) values ($1, 'pulse', 'Margin reader') returning id",
      [mine.orgId],
    );
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'pulse');
      expect(ids(await panelFor(viewer, customer))).not.toContain('pulse.customer.profit');
      await mine.query(
        "insert into core.role_permissions (role_id, permission) values ($1, 'pulse.workspace.read'), ($1, 'pulse.money.read')",
        [role!.id],
      );
      await mine.query(
        "insert into core.member_roles (org_id, user_id, app, role_id) values ($1, $2, 'pulse', $3)",
        [mine.orgId, viewer.userId, role!.id],
      );
      expect(ids(await panelFor(viewer, customer))).toContain('pulse.customer.profit');
      // A money deny on the same role wins.
      await mine.query(
        "insert into core.role_permissions (role_id, permission, effect) values ($1, 'pulse.money', 'deny')",
        [role!.id],
      );
      expect(ids(await panelFor(viewer, customer))).not.toContain('pulse.customer.profit');
    } finally {
      vi.unstubAllEnvs();
      await mine.query('delete from core.roles where id = $1', [role!.id]);
    }
  });

  it('does not find a customer of another organization, either way round', async () => {
    await expect(panelFor(owner, theirCustomer)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(panelFor(outsider, customer)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(panelFor(owner, 'not-an-id')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('does not find a vendor of another organization, either way round', async () => {
    const access = await ledgerAccessFor(owner);
    await expect(vendorPanel(owner, access, theirVendor)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(vendorPanel(outsider, await ledgerAccessFor(outsider), vendor)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('shows the vendor with what is owed', async () => {
    const panel = await vendorPanel(owner, await ledgerAccessFor(owner), vendor);
    expect(panel.subject).toEqual({ kind: 'vendor', name: 'Panel Vendor', status: 'Active' });
    expect(ids(panel)).toEqual(['core.vendor.overview', 'ledger.vendor.payables']);
    expect(panel.sections[1]?.content?.facts).toEqual([
      { label: 'You owe', value: '$0.00' },
      { label: 'Past due', value: '$0.00' },
      { label: 'Open bills', value: '0' },
    ]);
  });

  it('refuses a person with no Ledger role before anything is read', async () => {
    await expect(panelFor(noRole, customer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(vendorPanel(noRole, await ledgerAccessFor(noRole), vendor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('gives a Ledger viewer the money and no action', async () => {
    const panel = await panelFor(viewer, customer);
    const money = panel.sections.find((s) => s.id === 'ledger.customer.financials');
    expect(money?.content).not.toBeNull();
    expect(money?.actions).toEqual([]);
  });

  it('lists the projects for the customer by the visibility rule of Projects, per person', async (test) => {
    if (!projectsHere) return test.skip();
    const rows = async (ctx: DomainContext) =>
      (await panelFor(ctx, customer)).sections
        .find((s) => s.id === 'projects.customer.projects')
        ?.content?.rows?.map((row) => row.title);
    // The owner of the organization sees both; a member sees the open one and not the private one.
    expect(await rows(owner)).toEqual(['Open work', 'Private work']);
    expect(await rows(viewer)).toEqual(['Open work']);
  });

  it('shows Pulse profit only to a person Pulse shows money to', async (test) => {
    if (!pulseHere) return test.skip();
    // The owner of the organization is an owner in Pulse; the member holds no Pulse role.
    const ownerPanel = await panelFor(owner, customer);
    const profit = ownerPanel.sections.find((s) => s.id === 'pulse.customer.profit');
    expect(profit?.content?.facts.map((fact) => fact.label)).toEqual(
      expect.arrayContaining(['Period', 'Revenue', 'Cost', 'Profit', 'Open jobs']),
    );
    expect(ids(await panelFor(viewer, customer))).not.toContain('pulse.customer.profit');
    // Pulse has no client for the other organization's customer.
    expect(ids(await panelFor(outsider, theirCustomer))).not.toContain('pulse.customer.profit');
  });
});
