/**
 * The product, vendor and facility panels in the WMS (UX-09, T-25): which sections one person gets, and that
 * a section they do not get is never read. The record reads are faked; the plan, switches, roles and scopes go
 * through the real resolver.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panelTenant } from '@kitstak/capabilities/entity-panel';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { ModuleAccess } from '@kitstak/entitlements';
import type { RoleAssignment } from '@kitstak/permissions';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { recordPanelAction } from '@/components/shared/record-panel';

const ORG = '11111111-1111-4111-8111-111111111111';
type Access = Record<'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger', ModuleAccess>;
const FULL: Access = {
  crm: 'full',
  wms: 'full',
  projects: 'full',
  pulse: 'full',
  crew: 'full',
  ledger: 'full',
};

const state = vi.hoisted(() => ({
  access: {} as Record<string, string>,
  core: [] as unknown[],
}));
const reads = vi.hoisted(() => ({
  getProductDetail: vi.fn(),
  getVendor: vi.fn(),
  getWarehouse: vi.fn(),
  openWorkOf: vi.fn(),
}));

vi.mock('@/server/repositories/products-detail', () => ({ getProductDetail: reads.getProductDetail }));
vi.mock('@/server/repositories/vendors', () => ({ getVendor: reads.getVendor }));
vi.mock('@/server/repositories/warehouses', () => ({
  getWarehouse: reads.getWarehouse,
  openWorkOf: reads.openWorkOf,
}));
vi.mock('./viewer', async (original) => ({
  ...(await original<typeof import('./viewer')>()),
  panelOrg: async (_db: unknown, orgId: string) => panelTenant(orgId, state.access as Access, []),
  coreAssignments: async () => state.core,
}));

const { facilityPanel, productPanel, recordPanelTypes, vendorPanel } = await import('./panels');
const { wmsRecordAssignments } = await import('./viewer');

const db = {} as AppDb;
const wms = (id: string, scopes?: RoleAssignment['scopes']) => templateAssignment('wms', id, scopes)!;
/** The warehouse's own roles carry no scope; Core roles do. */
const legacy = (id: string): RoleAssignment => {
  const { scopes: _scopes, ...rest } = wms(id, { warehouse: 'all', client: 'all' });
  return rest;
};
const auth = (assignments: readonly RoleAssignment[]): AuthContext =>
  ({
    user: { id: 'user-1', orgId: ORG },
    scope: { warehouseIds: ['wh-1'], clientIds: ['client-1'] },
    viewScope: { warehouseIds: ['wh-1'], clientIds: ['client-1'] },
    assignments,
  }) as unknown as AuthContext;
const ids = (panel: { sections: readonly { id: string }[] }) => panel.sections.map((s) => s.id);

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.core = [templateAssignment('core', 'core.member')!];
  reads.getProductDetail.mockResolvedValue({
    product: {
      id: 'p-1',
      clientId: 'client-1',
      clientName: 'Acme',
      sku: 'KIT-1',
      name: 'Starter kit',
      status: 'Active',
      productType: 'Kit',
    },
    totals: { onHand: 40, allocated: 5, damaged: 0, available: 35, openSo: 5, openPo: 0 },
    atp: [{ warehouseId: 'wh-1', warehouseCode: 'MAIN', onHand: 40, pickable: 35 }],
  });
  reads.getVendor.mockResolvedValue({
    id: 'v-1',
    clientId: 'client-1',
    clientName: 'Acme',
    displayName: 'Boxes',
    vendorName: 'Boxes Inc',
    isActive: true,
    openPoCount: 2,
    city: 'Reno',
    state: 'NV',
  });
  reads.getWarehouse.mockResolvedValue({
    id: 'wh-1',
    code: 'MAIN',
    name: 'Main warehouse',
    isActive: true,
    city: 'Reno',
    state: 'NV',
  });
  reads.openWorkOf.mockResolvedValue({ orders: 3, purchaseOrders: 1, jobs: 0 });
});

describe('entity panels in the WMS', () => {
  it('shows the product with its inventory and the edit action at full access', async () => {
    const panel = await productPanel(db, auth([legacy('wms.admin')]), 'p-1');
    expect(panel.subject).toEqual({ kind: 'product', name: 'Starter kit', code: 'KIT-1', status: 'Active' });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['core.product.overview', 'full', []],
      ['wms.product.inventory', 'full', ['edit']],
    ]);
    expect(panel.sections[1]!.content).toEqual({
      href: '/products/p-1',
      facts: [
        { label: 'On hand', value: '40' },
        { label: 'Available', value: '35' },
        { label: 'Allocated', value: '5' },
        { label: 'On open orders', value: '5' },
      ],
      rows: [{ id: 'wh-1', title: 'MAIN', detail: '40 on hand · 35 pickable' }],
    });
  });

  it('shows the vendor and the warehouse with their own sections', async () => {
    expect(ids(await vendorPanel(db, auth([legacy('wms.admin')]), 'v-1'))).toEqual([
      'core.vendor.overview',
      'wms.vendor.purchasing',
    ]);
    const facility = await facilityPanel(db, auth([legacy('wms.admin')]), 'wh-1');
    expect(facility.subject).toMatchObject({ kind: 'facility', code: 'MAIN', status: 'Active' });
    expect(ids(facility)).toEqual(['core.facility.overview', 'wms.facility.warehouse']);
  });

  it('a view only WMS shows read only sections with no action', async () => {
    state.access = { ...FULL, wms: 'read_only' };
    const panel = await productPanel(db, auth([legacy('wms.admin')]), 'p-1');
    const inventory = panel.sections.find((s) => s.id === 'wms.product.inventory')!;
    expect([inventory.access, inventory.actions]).toEqual(['read_only', []]);
  });

  it('a locked WMS adds no warehouse section and is never read', async () => {
    state.access = { ...FULL, wms: 'locked' };
    const facility = await facilityPanel(db, auth([legacy('wms.admin')]), 'wh-1');
    expect(ids(facility)).not.toContain('wms.facility.warehouse');
    expect(reads.openWorkOf).not.toHaveBeenCalled();
  });

  it('a person without the permission does not get the section', async () => {
    const custom: RoleAssignment = { app: 'wms', role: 'custom', permissions: ['wms.shipment_orders.view'] };
    expect(ids(await productPanel(db, auth([custom]), 'p-1'))).toEqual(['core.product.overview']);
    expect(ids(await vendorPanel(db, auth([custom]), 'v-1'))).toEqual(['core.vendor.overview']);
    expect(ids(await facilityPanel(db, auth([custom]), 'wh-1'))).toEqual(['core.facility.overview']);
    expect(reads.openWorkOf).not.toHaveBeenCalled();
  });

  it('a person without the edit permission gets the section with no action', async () => {
    const viewer: RoleAssignment = { app: 'wms', role: 'custom', permissions: ['wms.products.view'] };
    const panel = await productPanel(db, auth([viewer]), 'p-1');
    expect(panel.sections.find((s) => s.id === 'wms.product.inventory')!.actions).toEqual([]);
  });

  it('a person with no Core membership does not get the overview', async () => {
    state.core = [];
    expect(ids(await vendorPanel(db, auth([legacy('wms.admin')]), 'v-1'))).toEqual(['wms.vendor.purchasing']);
  });

  it('a Core role scoped to another client or warehouse grants nothing', async () => {
    const elsewhere = wms('wms.admin', { warehouse: ['wh-9'], client: ['client-9'] });
    expect(ids(await productPanel(db, auth([elsewhere]), 'p-1'))).toEqual(['core.product.overview']);
    expect(ids(await facilityPanel(db, auth([elsewhere]), 'wh-1'))).toEqual(['core.facility.overview']);
    const here = wms('wms.admin', { warehouse: ['wh-1'], client: ['client-1'] });
    expect(ids(await productPanel(db, auth([here]), 'p-1'))).toContain('wms.product.inventory');
    expect(ids(await facilityPanel(db, auth([here]), 'wh-1'))).toContain('wms.facility.warehouse');
  });

  it('a record the scoped read does not find is not found, and nothing is resolved', async () => {
    reads.getProductDetail.mockResolvedValue(null);
    await expect(productPanel(db, auth([legacy('wms.admin')]), 'p-9')).rejects.toMatchObject({ status: 404 });
    reads.getVendor.mockRejectedValue(Object.assign(new Error('Vendor not found'), { status: 404 }));
    await expect(vendorPanel(db, auth([legacy('wms.admin')]), 'v-9')).rejects.toMatchObject({ status: 404 });
  });

  it('a failed read keeps the section, with no content and no action', async () => {
    reads.openWorkOf.mockRejectedValue(new Error('boom'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const section = (await facilityPanel(db, auth([legacy('wms.admin')]), 'wh-1')).sections.find(
      (s) => s.id === 'wms.facility.warehouse',
    )!;
    expect([section.content, section.actions]).toEqual([null, []]);
    error.mockRestore();
  });
});

describe('warehouse roles for one record', () => {
  it('limits the warehouse own roles to the record place', () => {
    expect(wmsRecordAssignments(auth([legacy('wms.admin')]), { client: 'client-1' })[0]!.scopes).toEqual({
      client: ['client-1'],
    });
    expect(wmsRecordAssignments(auth([legacy('wms.admin')]), { warehouse: 'wh-1' })[0]!.scopes).toEqual({
      warehouse: ['wh-1'],
    });
  });

  it('keeps a Core scope, and a role limited to no warehouse grants nothing', () => {
    const some = wms('wms.admin', { warehouse: ['wh-1'], client: ['client-1'] });
    expect(wmsRecordAssignments(auth([some]), { client: 'client-1' })[0]!.scopes).toEqual({
      warehouse: 'all',
      client: ['client-1'],
    });
    const none = wms('wms.admin', { warehouse: [], client: 'all' });
    expect(wmsRecordAssignments(auth([none]), { client: 'client-1' })[0]!.permissions).toEqual([]);
  });

  it('drops roles of other apps', () => {
    const crm = templateAssignment('crm', 'crm.owner')!;
    expect(wmsRecordAssignments(auth([crm]), { client: 'client-1' })).toEqual([]);
  });
});

describe('the record types a page offers the panel for', () => {
  it('offers every type to a member, and none to a person without a section', async () => {
    expect(await recordPanelTypes(db, auth([]))).toEqual(['product', 'vendor', 'facility']);
    state.core = [];
    expect(await recordPanelTypes(db, auth([]))).toEqual([]);
  });

  it('offers what the warehouse role opens when Core opens nothing', async () => {
    state.core = [];
    const role = (permissions: readonly string[], scopes?: RoleAssignment['scopes']): RoleAssignment =>
      ({ app: 'wms', role: 'wms.custom', permissions, ...(scopes ? { scopes } : {}) }) as RoleAssignment;
    expect(await recordPanelTypes(db, auth([role(['wms.products.view'])]))).toEqual(['product']);
    const place = { client: ['client-1'], warehouse: ['wh-1'] };
    expect(await recordPanelTypes(db, auth([role(['wms.vendors.view'], place)]))).toEqual(['vendor']);
    expect(await recordPanelTypes(db, auth([role(['wms.reports.view'])]))).toEqual([]);
  });

  it('puts the action in the row menu only for an offered type', () => {
    const show = vi.fn();
    const target = { type: 'product', id: 'p-1', name: 'Tripod' } as const;
    expect(recordPanelAction([], target, show)).toEqual([]);
    expect(recordPanelAction(undefined, target, show)).toEqual([]);
    const [action] = recordPanelAction(['product'], target, show);
    action!.onSelect();
    expect(show).toHaveBeenCalledWith(target);
  });
});
