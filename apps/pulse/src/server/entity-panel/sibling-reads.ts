/**
 * What the Pulse client panel reads from other apps (UX-09, T-25), only through each app's bridge: the
 * person's Ledger role and what the customer owes (`@kitstak/ledger-bridge`), and the projects for the
 * customer this person can see (`@kitstak/pm-bridge`). Each bridge applies its own app's rule for this person
 * again. Read only.
 */
import 'server-only';
import { panelSection, type SectionContent } from '@kitstak/capabilities/entity-panel';
import { templateAssignment, type RoleAssignment } from '@kitstak/db/member-roles';
import {
  getCustomerBalance,
  ledgerUrls,
  listOpenInvoices,
  resolveLedgerAccess,
} from '@kitstak/ledger-bridge';
import { listLinkedWork, projectViewer, type BridgeProjectStatus } from '@kitstak/pm-bridge';
import { formatMoney } from '@/lib/format';
import { rangeLabel } from '@/lib/reports';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { appUrls } from '@/server/env';
import { siblingDb } from '@/server/integrations/detect';
import { logSoftFail } from '@/server/integrations/log';

const reader = (ctx: DomainContext) => ({ orgId: ctx.orgId, userId: ctx.userId });

/** The person's Ledger roles, as Ledger itself decides them. A failed read or no role grants nothing. */
export const ledgerRoles = scoped(async function ledgerRoles(
  ctx: DomainContext,
): Promise<readonly RoleAssignment[]> {
  return (await resolveLedgerAccess(siblingDb, reader(ctx))).assignments;
});

function dueLine(dueDate: string | null, daysPastDue: number): string | null {
  if (daysPastDue > 0) return daysPastDue === 1 ? '1 day past due' : `${daysPastDue} days past due`;
  return dueDate ? `Due ${rangeLabel({ from: dueDate, to: dueDate })}` : null;
}

/**
 * What the customer owes in Ledger. Ledger checks the person again. Null when Ledger is not there, the person
 * has no Ledger role, or Ledger hides money from them.
 */
export const customerFinancials = scoped(async function customerFinancials(
  ctx: DomainContext,
  customerId: string,
): Promise<SectionContent | null> {
  const [balance, open] = await Promise.all([
    getCustomerBalance(siblingDb, reader(ctx), { coreCustomerId: customerId }),
    listOpenInvoices(siblingDb, reader(ctx), { coreCustomerId: customerId, limit: 5 }),
  ]);
  if (!balance.available) {
    // The bridge answers a failed read in words instead of throwing: the section then says so.
    if (balance.reason === 'error') throw new Error('The Ledger balance could not be read.');
    return null;
  }
  if (balance.moneyHidden) return null;
  const urls = ledgerUrls(appUrls().ledger);
  const money = (label: string, cents: string | null) =>
    cents === null ? [] : [{ label, value: formatMoney(cents) }];
  return {
    href: urls.customer(customerId),
    facts: [
      ...money('Balance', balance.balanceCents),
      ...money('Past due', balance.pastDueCents),
      ...(balance.inDisputeCents !== null && BigInt(balance.inDisputeCents) > BigInt(0)
        ? money('In dispute', balance.inDisputeCents)
        : []),
      { label: 'Open invoices', value: String(balance.openCount) },
    ],
    rows: (open.available && !open.moneyHidden ? open.invoices : []).map((invoice) => ({
      id: invoice.id,
      title: invoice.number,
      detail: [
        invoice.balanceCents === null ? null : formatMoney(invoice.balanceCents),
        dueLine(invoice.dueDate, invoice.daysPastDue),
      ]
        .filter(Boolean)
        .join(' · '),
      href: urls.invoice(invoice.number),
    })),
  };
});

export interface LinkedProject {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: BridgeProjectStatus;
  readonly url: string;
}

export interface CustomerProjects {
  /** The projects for the customer that the Projects bridge shows this person. Never an archived one. */
  readonly projects: readonly LinkedProject[];
  /** The person's Projects roles for the resolver. Empty when they have no access to Projects. */
  readonly roles: readonly RoleAssignment[];
}

const NO_PROJECTS: CustomerProjects = { projects: [], roles: [] };

/**
 * The projects for one customer, by the visibility rule of Projects itself: the bridge finds the person
 * (`projectViewer`) and lists only projects they can see (`listLinkedWork`). The roles for the resolver are
 * the person's Core rows for Projects when Projects reads them, else the Projects template of their
 * membership; and the section's own read on exactly the projects the bridge showed, since the bridge does
 * not say which project role the person holds on each. A failed read shows no project and grants nothing.
 */
export const customerProjects = scoped(async function customerProjects(
  ctx: DomainContext,
  customerId: string,
): Promise<CustomerProjects> {
  try {
    const viewer = await projectViewer(siblingDb, reader(ctx));
    if (!viewer) return NO_PROJECTS;
    const work = await listLinkedWork(siblingDb, reader(ctx), [{ type: 'core_customer', id: customerId }], {
      projectsUrl: appUrls().projects,
    });
    const projects = work.projects
      .filter((project) => !project.archived)
      .map(({ id, key, name, status, url }) => ({ id, key, name, status, url }));
    const own = viewer.grants ?? [templateAssignment('projects', 'projects.' + viewer.role)];
    const seen: RoleAssignment | null = projects.length
      ? {
          app: 'projects',
          role: 'projects.project_viewer',
          permissions: [panelSection('projects.customer.projects').permission],
          scopes: { project: projects.map((project) => project.id) },
        }
      : null;
    return { projects, roles: [...own, seen].flatMap((role) => (role ? [role] : [])) };
  } catch (error) {
    logSoftFail(ctx.orgId, 'entity-panel.customerProjects', error);
    return NO_PROJECTS;
  }
});

const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');

/** The projects section: only the rows the resolver allows for this person. */
export function projectsSection(
  projects: readonly LinkedProject[],
  allowsRow: (place: { project: string }) => boolean,
): SectionContent | null {
  const mine = projects.filter((project) => allowsRow({ project: project.id }));
  if (mine.length === 0) return null;
  return {
    facts: [{ label: 'Projects', value: String(mine.length) }],
    rows: mine.slice(0, 8).map((project) => ({
      id: project.id,
      title: project.name,
      detail: [project.key, label(project.status)].join(' · '),
      href: project.url,
    })),
  };
}
