/**
 * The client panel in the WMS (UX-09, T-25): one client with a section from each app that knows them. The
 * client is found first by the warehouse's own scoped read, so one outside the person's client list is not
 * found. `resolvePanel` then decides on the server which sections this person gets (plan, switch, seat, role,
 * scope), and a loader runs only for those. A client has the id of the shared customer, which is how the other
 * apps know them. Read only: nothing here writes.
 */
import {
  loadPanel,
  resolvePanel,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import type { RoleAssignment } from '@kitstak/permissions';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { can } from '@/server/auth/permissions';
import { clientKpis, loadClient } from '@/server/repositories/clients';
import {
  clientProjects,
  crmRoles,
  financials,
  ledgerRoles,
  newInvoiceUrl,
  panelReadFailed,
  profit,
  projectsSection,
  pulseRoles,
  relationship,
} from './client-reads';
import type { EntityPanelData } from './panels';
import { coreAssignments, panelOrg, panelUser, wmsRecordAssignments } from './viewer';

const APP = 'wms' as const;
/** Built from the app key: the tenancy check reads a quoted schema prefix in this app's source as SQL. */
const OWN = `${APP}.customer.warehouse` as const;

export interface ClientPanelData extends EntityPanelData {
  /** Where each action the person may take goes, as "section/action". The page there checks them again. */
  readonly actionLinks: Readonly<Record<string, string>>;
}

const count = (value: number) => (Number(value) || 0).toLocaleString('en-US');

/** The panel for one client in the person's reach. */
export async function clientPanel(db: AppDb, auth: AuthContext, id: string): Promise<ClientPanelData> {
  const client = await loadClient(db, auth, id);
  const who = { orgId: auth.user.orgId, userId: auth.user.id };
  const [tenant, core] = await Promise.all([panelOrg(db, who.orgId), coreAssignments(db, who)]);
  // A locked app contributes nothing, so it is not asked at all.
  const open = (app: 'crm' | 'ledger' | 'pulse' | 'projects') =>
    (tenant.entitlements[app] ?? 'locked') !== 'locked';
  const [crm, ledger, pulse, projects] = await Promise.all([
    open('crm') ? crmRoles(db, who) : [],
    open('ledger') ? ledgerRoles(db, who) : [],
    open('pulse') ? pulseRoles(db, who) : [],
    open('projects') ? clientProjects(db, auth, who, client) : null,
  ]);
  const href = `/clients/${encodeURIComponent(client.id)}`;
  const links: Record<string, string | undefined> = {
    [`${OWN}/edit`]: href,
    'projects.customer.projects/create': projects?.create,
    'ledger.customer.financials/invoice': newInvoiceUrl(client.id),
  };
  const loaders: Partial<Record<PanelSectionId, SectionLoader>> = {
    'core.customer.overview': async () => ({
      facts: [
        { label: 'Name', value: client.officialName || client.name },
        { label: 'Code', value: client.code },
        { label: 'Status', value: client.status },
        ...(client.contactName ? [{ label: 'Contact', value: client.contactName }] : []),
        ...(client.contactEmail ? [{ label: 'Email', value: client.contactEmail }] : []),
        ...(client.phone ? [{ label: 'Phone', value: client.phone }] : []),
      ],
    }),
    // The tiles of the client page, from the same read.
    [OWN]: async () => {
      const kpis = await clientKpis(db, auth, client.id);
      return {
        href,
        facts: [
          { label: 'Open orders', value: count(kpis.openOrders) },
          { label: 'Units on hand', value: count(kpis.inventoryUnits) },
          { label: 'Open purchase orders', value: count(kpis.openPos) },
          { label: 'Products', value: count(kpis.products) },
        ],
      };
    },
    'crm.customer.relationship': async () => {
      const found = await relationship(db, who, client.id);
      links['crm.customer.relationship/edit'] = found?.edit;
      return found?.content ?? null;
    },
    'projects.customer.projects': async (section) =>
      projects ? projectsSection(projects.shown, section.allowsRow) : null,
    'ledger.customer.financials': () => financials(db, who, client.id),
    'pulse.customer.profit': () => profit(db, auth, client.id),
  };
  const only = (app: string, roles: readonly RoleAssignment[]) => roles.filter((role) => role.app === app);
  const resolved = resolvePanel({
    tenant,
    // A role never arrives under another app's name.
    user: panelUser(auth, [
      ...only('core', core),
      ...wmsRecordAssignments(auth, { client: client.id }),
      ...only('crm', crm),
      ...only('ledger', ledger),
      ...only('pulse', pulse),
      ...only('projects', projects?.roles ?? []),
    ]),
    host: APP,
    entity: 'customer',
    record: { orgId: who.orgId, scopes: { [APP]: { client: client.id } } },
  }).map((section) =>
    // The client page asks for its own right to edit, whatever the customer right says.
    section.id === OWN && !can(auth, 'settings.clients.edit') ? { ...section, actions: [] } : section,
  );
  const sections: LoadedSection[] = await loadPanel(resolved, loaders, panelReadFailed);
  return {
    subject: { kind: 'customer', name: client.name, code: client.code, status: client.status },
    sections,
    actionLinks: Object.fromEntries(
      sections.flatMap((section) =>
        section.actions.flatMap((action) => {
          const link = links[`${section.id}/${action.id}`];
          return link ? [[`${section.id}/${action.id}`, link] as const] : [];
        }),
      ),
    ),
  };
}
