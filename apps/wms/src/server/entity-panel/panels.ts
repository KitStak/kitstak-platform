/**
 * The product, vendor and facility panels in the WMS (UX-09, T-25). Each record is found by the warehouse's
 * own scoped read, so a record outside the person's clients or warehouses is not found. `resolvePanel` then
 * decides on the server which sections this person gets (plan, switch, seat, role, scope), and a loader runs
 * only for those.
 */
import {
  loadPanel,
  resolvePanel,
  type EntityType,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import type { AppDb } from '@/server/api/db';
import { notFoundError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { getProductDetail } from '@/server/repositories/products-detail';
import { getVendor } from '@/server/repositories/vendors';
import { getWarehouse, openWorkOf } from '@/server/repositories/warehouses';
import { coreAssignments, panelOrg, panelUser, wmsRecordAssignments, type WmsPlace } from './viewer';

const APP = 'wms' as const;
/**
 * The warehouse's own sections. The ids are built from the app key because the tenancy check reads a quoted
 * schema prefix in this app's source as SQL the tenant rewriter would miss.
 */
const OWN = {
  inventory: `${APP}.product.inventory`,
  purchasing: `${APP}.vendor.purchasing`,
  warehouse: `${APP}.facility.warehouse`,
} as const;

export interface EntityPanelData {
  readonly subject: {
    readonly kind: EntityType;
    readonly name: string;
    readonly code?: string;
    readonly status?: string;
  };
  readonly sections: readonly LoadedSection[];
}

const count = (value: number) => String(Number(value) || 0);
const status = (active: boolean) => (active ? 'Active' : 'Inactive');

async function sectionsFor(
  db: AppDb,
  auth: AuthContext,
  entity: EntityType,
  place: WmsPlace,
  loaders: Partial<Record<PanelSectionId, SectionLoader>>,
): Promise<LoadedSection[]> {
  const who = { orgId: auth.user.orgId, userId: auth.user.id };
  const [tenant, core] = await Promise.all([panelOrg(db, who.orgId), coreAssignments(db, who)]);
  const sections = resolvePanel({
    tenant,
    user: panelUser(auth, [...core, ...wmsRecordAssignments(auth, place)]),
    host: 'wms',
    entity,
    record: {
      orgId: who.orgId,
      scopes: { wms: Object.fromEntries(Object.entries(place).filter(([, id]) => typeof id === 'string')) },
    },
  });
  return loadPanel(sections, loaders, (id, error) =>
    console.error('[wms] entity panel section read failed', id, error),
  );
}

const RECORD_PANELS = ['product', 'vendor', 'facility'] as const;

/**
 * The record types this person can get at least one section for, on some record. The pages offer the panel only
 * for these; each panel request still decides for its own record. A failed read offers none.
 */
export async function recordPanelTypes(db: AppDb, auth: AuthContext): Promise<EntityType[]> {
  const who = { orgId: auth.user.orgId, userId: auth.user.id };
  try {
    const [tenant, core] = await Promise.all([panelOrg(db, who.orgId), coreAssignments(db, who)]);
    const user = panelUser(auth, [...core, ...wmsRecordAssignments(auth, {})]);
    return RECORD_PANELS.filter(
      (entity) =>
        resolvePanel({ tenant, user, host: 'wms', entity, record: { orgId: who.orgId } }).length > 0,
    );
  } catch (error) {
    console.error('[wms] entity panel types read failed', error);
    return [];
  }
}

/** The panel for one product. */
export async function productPanel(db: AppDb, auth: AuthContext, id: string): Promise<EntityPanelData> {
  const detail = await getProductDetail(db, auth.scope, auth.viewScope, id);
  if (!detail) throw notFoundError('Product');
  const { product, totals } = detail;
  const href = `/products/${encodeURIComponent(product.id)}`;
  return {
    subject: { kind: 'product', name: product.name, code: product.sku, status: product.status },
    sections: await sectionsFor(
      db,
      auth,
      'product',
      { client: product.clientId },
      {
        'core.product.overview': async () => ({
          facts: [
            { label: 'SKU', value: product.sku },
            { label: 'Client', value: product.clientName },
            { label: 'Status', value: product.status },
            ...(product.productType ? [{ label: 'Type', value: product.productType }] : []),
          ],
        }),
        [OWN.inventory]: async () => ({
          href,
          facts: [
            { label: 'On hand', value: count(totals.onHand) },
            { label: 'Available', value: count(totals.available) },
            { label: 'Allocated', value: count(totals.allocated) },
            ...(totals.damaged > 0 ? [{ label: 'Damaged', value: count(totals.damaged) }] : []),
            ...(totals.openSo > 0 ? [{ label: 'On open orders', value: count(totals.openSo) }] : []),
            ...(totals.openPo > 0 ? [{ label: 'On the way in', value: count(totals.openPo) }] : []),
          ],
          rows: detail.atp.slice(0, 5).map((row) => ({
            id: row.warehouseId,
            title: row.warehouseCode,
            detail: `${count(row.onHand)} on hand · ${count(row.pickable)} pickable`,
          })),
        }),
      },
    ),
  };
}

/** The panel for one vendor. */
export async function vendorPanel(db: AppDb, auth: AuthContext, id: string): Promise<EntityPanelData> {
  const vendor = await getVendor(db, auth.scope, id);
  const href = '/receiving/vendors';
  const place = [vendor.city, vendor.state].filter(Boolean).join(', ');
  return {
    subject: { kind: 'vendor', name: vendor.vendorName, status: status(vendor.isActive) },
    sections: await sectionsFor(
      db,
      auth,
      'vendor',
      { client: vendor.clientId },
      {
        'core.vendor.overview': async () => ({
          facts: [
            { label: 'Name', value: vendor.vendorName },
            ...(vendor.displayName && vendor.displayName !== vendor.vendorName
              ? [{ label: 'Known here as', value: vendor.displayName }]
              : []),
            { label: 'Status', value: status(vendor.isActive) },
            ...(place ? [{ label: 'Ships from', value: place }] : []),
          ],
        }),
        [OWN.purchasing]: async () => ({
          href,
          facts: [
            { label: 'Client', value: vendor.clientName },
            { label: 'Open purchase orders', value: count(vendor.openPoCount) },
          ],
        }),
      },
    ),
  };
}

/** The panel for one warehouse. */
export async function facilityPanel(db: AppDb, auth: AuthContext, id: string): Promise<EntityPanelData> {
  const warehouse = await getWarehouse(db, auth, id);
  const href = '/settings/warehouses';
  const place = [warehouse.city, warehouse.state].filter(Boolean).join(', ');
  return {
    subject: {
      kind: 'facility',
      name: warehouse.name,
      code: warehouse.code,
      status: status(warehouse.isActive),
    },
    sections: await sectionsFor(
      db,
      auth,
      'facility',
      { warehouse: warehouse.id },
      {
        'core.facility.overview': async () => ({
          facts: [
            { label: 'Code', value: warehouse.code },
            { label: 'Status', value: status(warehouse.isActive) },
            ...(place ? [{ label: 'Place', value: place }] : []),
          ],
        }),
        [OWN.warehouse]: async () => {
          const work = await openWorkOf(db, warehouse.id);
          return {
            href,
            facts: [
              { label: 'Open orders', value: count(work.orders) },
              { label: 'Open purchase orders', value: count(work.purchaseOrders) },
              { label: 'Open jobs', value: count(work.jobs) },
            ],
          };
        },
      },
    ),
  };
}
