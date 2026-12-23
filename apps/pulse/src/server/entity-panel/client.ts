/**
 * The client panel in Pulse (UX-09, T-25): one client with a section from each app that knows them. The
 * client is found first by Pulse's own scoped read and the person must see money, as on the client page.
 * `resolvePanel` then decides on the server which sections this person gets (plan, switch, role), and a loader
 * runs only for those. Read only: nothing here writes.
 *
 * Ledger and Projects know the client by the shared customer record, so a client with no link to one shows
 * only what Pulse has. The CRM and warehouse sections have no loader: Pulse has no bridge to either app for
 * them, so they do not show.
 */
import 'server-only';
import {
  loadPanel,
  resolvePanel,
  type EntityType,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import { PULSE_STATUS_LABELS } from '@/lib/constants';
import { formatMoney, formatPercentBp } from '@/lib/format';
import { rangeLabel, resolveRange } from '@/lib/reports';
import { routes } from '@/lib/routes';
import { scoped } from '@/server/db/scope';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { requireMoney } from '@/server/domain/access';
import { getClient, listSites } from '@/server/domain/catalog';
import { getProfit } from '@/server/domain/profit';
import { getSettings } from '@/server/domain/settings';
import { logSoftFail } from '@/server/integrations/log';
import { customerFinancials, customerProjects, ledgerRoles, projectsSection } from './sibling-reads';
import { coreAssignments, panelOrg, panelUser, pulseRoles } from './viewer';

export interface EntityPanelData {
  readonly subject: {
    readonly kind: EntityType;
    readonly name: string;
    readonly code?: string;
    readonly status?: string;
  };
  readonly sections: readonly LoadedSection[];
}

/** The period the client page opens with, in the same days, so both show the same numbers. */
async function pagePeriod(ctx: DomainContext): Promise<{ from: string; to: string }> {
  const [settings, sites] = await Promise.all([getSettings(ctx), listSites(ctx)]);
  const site = sites.find((item) => item.isDefault) ?? sites[0];
  return resolveRange('last_90', site?.today ?? todayInZone(settings.timezone), settings.weekStart);
}

/** The panel for one client of the session's organization. An unknown or foreign client is not found. */
export const clientPanel = scoped(async function clientPanel(
  ctx: DomainContext,
  id: string,
): Promise<EntityPanelData> {
  await requireMoney(ctx);
  const client = await getClient(ctx, id);
  const customerId = client.coreCustomerId;
  const [tenant, core, pulse] = await Promise.all([
    panelOrg(ctx.orgId),
    coreAssignments(ctx),
    pulseRoles(ctx),
  ]);
  // A locked app contributes nothing, so its bridge is not asked at all.
  const open = (app: 'ledger' | 'projects') => (tenant.entitlements[app] ?? 'locked') !== 'locked';
  const [ledger, projects] = await Promise.all([
    customerId && open('ledger') ? ledgerRoles(ctx) : [],
    customerId && open('projects') ? customerProjects(ctx, customerId) : { projects: [], roles: [] },
  ]);
  const status = client.deletedAt ? 'Deleted' : client.status === 'inactive' ? 'Not active' : 'Active';
  const loaders: Partial<Record<PanelSectionId, SectionLoader>> = {
    'core.customer.overview': async () => ({
      facts: [
        { label: 'Code', value: client.code },
        { label: 'Status', value: status },
        ...(client.contactName ? [{ label: 'Contact', value: client.contactName }] : []),
        ...(client.contactEmail ? [{ label: 'Email', value: client.contactEmail }] : []),
        ...(client.phone ? [{ label: 'Phone', value: client.phone }] : []),
      ],
    }),
    'pulse.customer.profit': async () => {
      const period = await pagePeriod(ctx);
      const profit = await getProfit(ctx, 'job', { ...period, clientId: client.id });
      if (profit.moneyHidden) return null;
      const money = (label: string, cents: number | null) =>
        cents === null ? [] : [{ label, value: formatMoney(cents) }];
      return {
        href: routes.client(client.id),
        facts: [
          { label: 'Period', value: rangeLabel(period) },
          ...money('Revenue', profit.total.revenueCents),
          ...money('Cost', profit.total.costCents),
          ...money('Profit', profit.total.profitCents),
          ...(profit.total.marginBp === null
            ? []
            : [{ label: 'Job margin', value: formatPercentBp(profit.total.marginBp) }]),
          { label: 'Open jobs', value: String(client.openJobCount ?? 0) },
        ],
        // Work on the client with no job has no page of its own, so it is in the totals only. The biggest jobs come first.
        rows: profit.rows
          .filter((row) => row.key !== 'none')
          .sort((a, b) => (b.revenueCents ?? 0) - (a.revenueCents ?? 0))
          .slice(0, 5)
          .map((row) => ({
            id: row.key,
            title: row.sublabel ?? row.label,
            detail: [
              row.sublabel ? row.label : null,
              row.profitCents === null ? null : `${formatMoney(row.profitCents)} profit`,
              row.riskStatus ? PULSE_STATUS_LABELS[row.riskStatus] : null,
            ]
              .filter(Boolean)
              .join(' · '),
            href: routes.job(row.label),
          })),
      };
    },
    ...(customerId
      ? {
          'ledger.customer.financials': () => customerFinancials(ctx, customerId),
          'projects.customer.projects': async (section) =>
            projectsSection(projects.projects, section.allowsRow),
        }
      : {}),
  };
  const sections = resolvePanel({
    tenant,
    user: panelUser(ctx, { pulse, core, bridged: [...ledger, ...projects.roles] }),
    host: 'pulse',
    entity: 'customer',
    // The client was read under the session's organization. Pulse roles carry no place.
    record: { orgId: ctx.orgId },
  });
  return {
    subject: { kind: 'customer', name: client.name, code: client.code, status },
    sections: await loadPanel(sections, loaders, (section, error) =>
      logSoftFail(ctx.orgId, `entity-panel.${section}`, error),
    ),
  };
});
