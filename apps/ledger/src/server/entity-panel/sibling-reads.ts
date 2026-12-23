/**
 * What the Ledger panels read from other apps (UX-09, T-25), only through each app's bridge: the person's Pulse
 * role and a customer's profit (`@kitstak/pulse-bridge`), and the projects for a customer this person can see
 * (`@kitstak/pm-bridge`). Each bridge applies its own app's rule for this person again. Read only.
 *
 * The Pulse and Projects schemas have no Ledger policy, so the plain role of the database guard cannot read
 * them: each read runs `asSystem`, always with this workspace's org id and the signed in person as the reader.
 */
import 'server-only';
import { panelSection, type SectionContent } from '@kitstak/capabilities/entity-panel';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import {
  listLinkedWork,
  projectViewer,
  type BridgeExecutor as ProjectsExecutor,
  type BridgeProjectStatus,
} from '@kitstak/pm-bridge';
import {
  getClientProfit,
  pulseUrls,
  resolvePulseAccess,
  type BridgeExecutor as PulseExecutor,
} from '@kitstak/pulse-bridge';
import { formatCents, formatMarginBp } from '@kitstak/pulse-bridge/format';
import { formatIsoDate } from '@/lib/dates';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { appUrls } from '@/server/env';

type Who = Pick<DomainContext, 'orgId' | 'userId'>;

const reader = (who: Who) => ({ orgId: who.orgId, userId: who.userId });

/**
 * The person's Pulse read for the resolver, from what Pulse itself decided for them. The bridge answers rights,
 * not roles: a custom role has no built in name, so nothing is rebuilt from the role name. A failed read, no
 * access or no money right grants nothing.
 */
export const pulseRoles = scoped(async function pulseRoles(who: Who): Promise<readonly RoleAssignment[]> {
  const access = await asSystem(
    'sibling read: the Pulse role of the signed in person for the entity panel (the Pulse schema has no Ledger policy)',
    () => resolvePulseAccess(db as unknown as PulseExecutor, reader(who)),
  );
  if (access.canRead === false || !access.seesMoney) return [];
  return [
    {
      app: 'pulse',
      role: 'pulse.viewer',
      permissions: ['pulse.workspace.read', panelSection('pulse.customer.profit').permission],
    },
  ];
});

/**
 * What Pulse earns on this customer in the last 30 days and their open jobs. Pulse checks the person again.
 * Null when Pulse is not there, the person has no Pulse role, Pulse hides money from them, or Pulse has no
 * client for this customer.
 */
export const customerProfit = scoped(async function customerProfit(
  who: Who,
  customerId: string,
): Promise<SectionContent | null> {
  const profit = await asSystem(
    'sibling read: this workspace own Pulse client profit for the entity panel (the Pulse schema has no Ledger policy)',
    () =>
      getClientProfit(
        db as unknown as PulseExecutor,
        reader(who),
        { coreCustomerId: customerId },
        { jobLimit: 5 },
      ),
  );
  if (!profit.available || profit.moneyHidden || !profit.client) return null;
  const { period } = profit;
  const urls = pulseUrls(appUrls().pulse);
  const money = (label: string, cents: number | null) =>
    cents === null ? [] : [{ label, value: formatCents(cents) }];
  return {
    href: urls.path(profit.client.path),
    facts: [
      { label: 'Period', value: `${formatIsoDate(period.from)} to ${formatIsoDate(period.to)}` },
      ...money('Revenue', period.revenueCents),
      ...money('Cost', period.costCents),
      ...money('Profit', period.profitCents),
      ...(period.marginBp === null ? [] : [{ label: 'Margin', value: formatMarginBp(period.marginBp) }]),
      { label: 'Open jobs', value: String(profit.openJobs) },
      ...(profit.atRisk > 0 ? [{ label: 'At risk', value: String(profit.atRisk) }] : []),
      ...(profit.losing > 0 ? [{ label: 'Losing money', value: String(profit.losing) }] : []),
    ],
    rows: profit.jobs.slice(0, 5).map((job) => ({
      id: job.id,
      title: job.name,
      detail: [job.number, job.statusLabel, job.riskLabel].filter(Boolean).join(' · '),
      href: urls.path(job.path),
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
 * membership; and the project viewer role on exactly the projects the bridge showed, since the bridge does
 * not say which project role the person holds on each. A failed read shows no project and grants nothing.
 */
export const customerProjects = scoped(async function customerProjects(
  who: Who,
  customerId: string,
): Promise<CustomerProjects> {
  try {
    return await asSystem(
      'sibling read: this workspace own Projects linked to a customer for the entity panel (the pm schema has no Ledger policy)',
      async () => {
        const executor = db as unknown as ProjectsExecutor;
        const viewer = await projectViewer(executor, reader(who));
        if (!viewer) return NO_PROJECTS;
        const work = await listLinkedWork(
          executor,
          reader(who),
          [{ type: 'core_customer', id: customerId }],
          { projectsUrl: appUrls().projects },
        );
        const projects = work.projects
          .filter((project) => !project.archived)
          .map(({ id, key, name, status, url }) => ({ id, key, name, status, url }));
        const own = viewer.grants ?? [templateAssignment('projects', 'projects.' + viewer.role)];
        // A project role is held through the project, so no template row stands for it here: the grant is
        // the section's own read, on exactly the projects the bridge showed.
        const seen: RoleAssignment | null = projects.length
          ? {
              app: 'projects',
              role: 'projects.project_viewer',
              permissions: [panelSection('projects.customer.projects').permission],
              scopes: { project: projects.map((project) => project.id) },
            }
          : null;
        return { projects, roles: [...own, seen].flatMap((role) => (role ? [role] : [])) };
      },
    );
  } catch {
    // A database error may carry record names from query parameters.
    console.error('[ledger] entity panel Projects read failed');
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
