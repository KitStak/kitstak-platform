/**
 * The project panel in Projects (UX-09, T-25): one project, with a section from each app that knows it.
 * `resolvePanel` decides on the server which sections this person gets (plan, switch, seat, role, scope); a
 * loader then reads only those. The project itself is found by the Projects visibility rule, so a project the
 * person cannot see is not found.
 */
import 'server-only';
import {
  loadPanel,
  resolvePanel,
  type LoadedSection,
  type PanelSectionId,
  type SectionLoader,
} from '@kitstak/capabilities/entity-panel';
import { PROJECT_HEALTH_LABELS, PROJECT_STATUS_LABELS } from '@/lib/constants';
import { formatRange } from '@/lib/dates';
import type { DomainContext } from '@/server/domain/_shared';
import { requireProject } from '@/server/domain/access';
import { listProjects } from '@/server/domain/projects';
import { projectAssignments } from './customer-reads';
import { linkedDeal, profitSection, pulseRoles } from './project-reads';
import { crmAssignments, crmReach, panelOrg, panelUser } from './viewer';

export interface ProjectPanel {
  readonly subject: {
    readonly kind: 'project';
    readonly name: string;
    readonly code: string;
    readonly status: string;
  };
  readonly sections: readonly LoadedSection[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The panel for one project. A project the person cannot see, or of another organization, is not found. A
 * section the person may not see is never read.
 */
export async function projectPanel(ctx: DomainContext, ref: string): Promise<ProjectPanel> {
  const { project, role } = await requireProject(ctx, UUID.test(ref) ? { id: ref } : { key: ref });
  const [tenant, crm, pulse, summaries] = await Promise.all([
    panelOrg(ctx.orgId),
    crmAssignments(ctx).catch((error: unknown) => {
      console.error('[projects] entity panel CRM roles read failed', error);
      return [];
    }),
    pulseRoles(ctx),
    listProjects(ctx, { ids: [project.id], includeArchived: true }),
  ]);
  const user = panelUser(ctx, [...projectAssignments([{ id: project.id, role }]), ...crm, ...pulse]);
  const sections = resolvePanel({
    tenant,
    user,
    host: 'projects',
    entity: 'project',
    record: { orgId: project.orgId, scopes: { projects: { project: project.id } } },
  });

  const reach = crmReach(crm);
  const progress = summaries[0]?.progress;
  const loaders: Partial<Record<PanelSectionId, SectionLoader>> = {
    'projects.project.overview': async () => ({
      href: `/p/${encodeURIComponent(project.key)}`,
      facts: [
        { label: 'Status', value: PROJECT_STATUS_LABELS[project.status] },
        ...(project.health ? [{ label: 'Health', value: PROJECT_HEALTH_LABELS[project.health] }] : []),
        ...(project.startDate || project.dueDate
          ? [{ label: 'Dates', value: formatRange(project.startDate, project.dueDate) }]
          : []),
        ...(progress && progress.total > 0
          ? [{ label: 'Tasks done', value: `${progress.done} of ${progress.total}` }]
          : []),
        ...(progress && progress.overdue > 0 ? [{ label: 'Overdue', value: String(progress.overdue) }] : []),
      ],
    }),
    'crm.project.deal': () => linkedDeal(ctx, project.crmItemId, reach),
    'pulse.project.profit': () => profitSection(ctx, project),
  };
  return {
    subject: {
      kind: 'project',
      name: project.name,
      code: project.key,
      status: PROJECT_STATUS_LABELS[project.status],
    },
    sections: await loadPanel(sections, loaders, (id, error) =>
      console.error('[projects] entity panel section read failed', id, error),
    ),
  };
}
