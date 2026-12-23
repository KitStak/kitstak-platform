/**
 * The project panel in Projects (UX-09, T-25): which sections one person gets, and that a section they do not
 * get is never read. The reads are faked; the plan, switches and roles go through the real resolver.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panelTenant } from '@kitstak/capabilities/entity-panel';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { ModuleAccess } from '@kitstak/entitlements';
import { pulseAssignments } from '@kitstak/pulse-bridge/permissions';
import type { DomainContext } from '@/server/domain/_shared';

const ORG = '11111111-1111-4111-8111-111111111111';
const PROJECT = '33333333-3333-4333-8333-333333333333';
const DEAL = '44444444-4444-4444-8444-444444444444';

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
  switches: [] as [string, boolean][],
  crm: [] as unknown[],
  pulse: [] as unknown[],
  role: 'owner' as string | null,
}));
const reads = vi.hoisted(() => ({ linkedDeal: vi.fn(), profitSection: vi.fn(), requireProject: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/domain/access', () => ({ requireProject: reads.requireProject }));
vi.mock('@/server/domain/projects', () => ({
  listProjects: async () => [{ id: PROJECT, progress: { total: 8, done: 3, overdue: 2, percent: 38 } }],
}));
vi.mock('./project-reads', () => ({
  linkedDeal: reads.linkedDeal,
  profitSection: reads.profitSection,
  pulseRoles: async () => state.pulse,
}));
vi.mock('./customer-reads', async () => {
  const { getTemplate } = await import('@kitstak/permissions');
  return {
    projectAssignments: (projects: readonly { id: string; role: string }[]) =>
      projects.flatMap(({ id, role }) => {
        const template = getTemplate('projects.project_' + role);
        return template
          ? [
              {
                app: 'projects',
                role: template.id,
                permissions: template.permissions,
                scopes: { project: [id] },
              },
            ]
          : [];
      }),
  };
});
vi.mock('./viewer', async (original) => ({
  ...(await original<typeof import('./viewer')>()),
  panelOrg: async (orgId: string) => panelTenant(orgId, state.access as Access, state.switches),
  crmAssignments: async () => state.crm,
}));

const { projectPanel } = await import('./project');

const ctx = (over: Partial<DomainContext> = {}): DomainContext => ({
  orgId: ORG,
  orgSlug: 'acme',
  userId: 'user-1',
  userName: 'Ada',
  orgRole: 'owner',
  coreAssignments: [templateAssignment('core', 'core.owner')!],
  actorKind: 'user',
  ...over,
});
const idsOf = async () => (await projectPanel(ctx(), 'ORN')).sections.map((s) => s.id);

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.switches = [];
  state.crm = [templateAssignment('crm', 'crm.owner')!];
  state.pulse = [...pulseAssignments('owner', true)];
  state.role = 'owner';
  reads.requireProject.mockImplementation(async () => {
    if (!state.role) throw Object.assign(new Error('That project was not found'), { code: 'NOT_FOUND' });
    return {
      role: state.role,
      project: {
        id: PROJECT,
        orgId: ORG,
        key: 'ORN',
        name: 'Orion launch',
        status: 'active',
        health: 'on_track',
        startDate: '2026-01-05',
        dueDate: null,
        crmItemId: DEAL,
        crmCustomerId: null,
      },
    };
  });
  reads.linkedDeal.mockResolvedValue({
    facts: [{ label: 'Deal', value: 'Orion' }],
    href: 'https://crm.test/d',
  });
  reads.profitSection.mockResolvedValue({
    facts: [{ label: 'Jobs', value: '2' }],
    href: 'https://pulse.test',
  });
});

describe('project panel in Projects', () => {
  it('shows every section at full access, with the edit action for an owner', async () => {
    const panel = await projectPanel(ctx(), 'ORN');
    expect(panel.subject).toEqual({
      kind: 'project',
      name: 'Orion launch',
      code: 'ORN',
      status: 'In progress',
    });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['projects.project.overview', 'full', ['edit']],
      ['crm.project.deal', 'full', []],
      ['pulse.project.profit', 'full', []],
    ]);
    expect(panel.sections[0]!.content).toEqual({
      href: '/p/ORN',
      facts: [
        { label: 'Status', value: 'In progress' },
        { label: 'Health', value: 'On track' },
        { label: 'Dates', value: 'Starts Jan 5' },
        { label: 'Tasks done', value: '3 of 8' },
        { label: 'Overdue', value: '2' },
      ],
    });
    expect(reads.linkedDeal).toHaveBeenCalledWith(expect.anything(), DEAL, 'all');
  });

  it('a locked app adds nothing and is never read', async () => {
    state.access = { ...FULL, crm: 'locked', pulse: 'locked' };
    expect(await idsOf()).toEqual(['projects.project.overview']);
    expect(reads.linkedDeal).not.toHaveBeenCalled();
    expect(reads.profitSection).not.toHaveBeenCalled();
  });

  it('a view only app adds a read only section', async () => {
    state.access = { ...FULL, crm: 'read_only', pulse: 'read_only' };
    const panel = await projectPanel(ctx(), 'ORN');
    expect(panel.sections.map((s) => [s.id, s.access])).toEqual([
      ['projects.project.overview', 'full'],
      ['crm.project.deal', 'read_only'],
      ['pulse.project.profit', 'read_only'],
    ]);
  });

  it('a view only Projects shows the project with no action', async () => {
    state.access = { ...FULL, projects: 'read_only' };
    const overview = (await projectPanel(ctx(), 'ORN')).sections[0]!;
    expect([overview.id, overview.access, overview.actions]).toEqual([
      'projects.project.overview',
      'read_only',
      [],
    ]);
  });

  it('a person with no role in an app does not get its section', async () => {
    state.crm = [];
    state.pulse = [];
    expect(await idsOf()).toEqual(['projects.project.overview']);
    expect(reads.linkedDeal).not.toHaveBeenCalled();
    expect(reads.profitSection).not.toHaveBeenCalled();
  });

  it('a Pulse role without the money permission does not get Profit', async () => {
    state.pulse = [...pulseAssignments('viewer', false)];
    expect(await idsOf()).not.toContain('pulse.project.profit');
    expect(reads.profitSection).not.toHaveBeenCalled();
  });

  it('a project viewer gets the overview with no edit action', async () => {
    state.role = 'viewer';
    const overview = (await projectPanel(ctx(), 'ORN')).sections[0]!;
    expect(overview.actions).toEqual([]);
  });

  it('sibling roles sent with the request are ignored', async () => {
    state.crm = [];
    state.pulse = [];
    const forged = ctx({
      assignments: [templateAssignment('crm', 'crm.owner')!, ...pulseAssignments('owner', true)],
    });
    expect((await projectPanel(forged, 'ORN')).sections.map((s) => s.id)).toEqual([
      'projects.project.overview',
    ]);
  });

  it('an integration switched off removes that section', async () => {
    state.switches = [
      ['projects.crm.deals', false],
      ['projects.pulse.profit', false],
    ];
    expect(await idsOf()).toEqual(['projects.project.overview']);
  });

  it('a failed read keeps the section, with no content and no action', async () => {
    reads.linkedDeal.mockRejectedValue(new Error('boom'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deal = (await projectPanel(ctx(), 'ORN')).sections.find((s) => s.id === 'crm.project.deal')!;
    expect([deal.content, deal.actions]).toEqual([null, []]);
    error.mockRestore();
  });

  it('a project with no linked deal or job shows no section for them', async () => {
    reads.linkedDeal.mockResolvedValue(null);
    reads.profitSection.mockResolvedValue(null);
    expect(await idsOf()).toEqual(['projects.project.overview']);
  });

  it('a project the person cannot see is not found and nothing is read', async () => {
    state.role = null;
    await expect(projectPanel(ctx(), 'ORN')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reads.linkedDeal).not.toHaveBeenCalled();
  });
});
