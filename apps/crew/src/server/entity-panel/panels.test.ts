/**
 * The employee and vendor panels in Crew (UX-09, T-25): which sections one reader gets, and that a section
 * they do not get is never read. Crew's record reads are faked; the plan, switches, roles and sites go through
 * the real resolver.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panelTenant } from '@kitstak/capabilities/entity-panel';
import { resolveRole, type CrewAccess } from '@kitstak/crew-bridge';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { ModuleAccess } from '@kitstak/entitlements';
import type { DomainContext } from '@/server/domain/_shared';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PERSON = '33333333-3333-4333-8333-333333333333';
const VENDOR = '44444444-4444-4444-8444-444444444444';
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
  crew: null as unknown,
  resolved: 0,
}));
const reads = vi.hoisted(() => ({
  getPerson: vi.fn(),
  readPersonSchedule: vi.fn(),
  readPersonAttendance: vi.fn(),
  getAgency: vi.fn(),
}));

vi.mock('@/server/domain/people', () => ({ getPerson: reads.getPerson }));
vi.mock('@/server/domain/person-schedule', () => ({ readPersonSchedule: reads.readPersonSchedule }));
vi.mock('@/server/domain/attendance', () => ({ readPersonAttendance: reads.readPersonAttendance }));
vi.mock('@/server/domain/agencies', () => ({ getAgency: reads.getAgency }));
vi.mock('@/server/domain/access', () => ({ crewAccessFor: async () => state.crew }));
vi.mock('@/server/entitlements', () => ({ orgPanelAccess: vi.fn() }));
vi.mock('@/server/integrations/sibling', () => ({ siblingRows: vi.fn() }));
vi.mock('./viewer', async (original) => ({
  ...(await original<typeof import('./viewer')>()),
  panelOrg: async (orgId: string) => {
    state.resolved += 1;
    return panelTenant(orgId, state.access as Access, []);
  },
  coreAssignments: async () => state.core,
}));

const { personPanel } = await import('./employee');
const { agencyPanel } = await import('./vendor');

const ctx: DomainContext = {
  orgId: ORG,
  orgSlug: 'kitstak',
  userId: USER,
  userName: 'Reader',
  orgRole: 'member',
  actorKind: 'user',
};
/** A Crew role as `crew.member_roles` gives it. */
const crew = (role: string, siteIds: readonly string[] | null = null): CrewAccess =>
  resolveRole({ explicit: { role, siteIds }, orgRole: 'member', defaultMemberRole: 'none' });
const person = (pay: 'shown' | 'hidden') => ({
  id: PERSON,
  number: '1002',
  displayName: 'Maria Lopez',
  kind: 'employee',
  status: 'active',
  homeSiteId: 'site-1',
  homeSiteName: 'Main',
  startDate: '2026-03-02',
  payType: pay === 'shown' ? 'hourly' : null,
  overtimeExempt: pay === 'shown' ? false : null,
  wageCents: pay === 'shown' ? 1950 : null,
  wages: pay === 'shown' ? [] : null,
  payHidden: pay === 'hidden',
});
const shift = (id: string, workDate: string, out = false) => ({
  id,
  workDate,
  time: '6:00 AM to 2:30 PM',
  paidMinutes: 480,
  siteName: 'Main',
  areaName: 'Kitting line 1',
  templateName: null,
  out,
});
const ids = (panel: { sections: readonly { id: string }[] }) => panel.sections.map((s) => s.id);
const section = (panel: { sections: readonly { id: string }[] }, id: string) =>
  panel.sections.find((s) => s.id === id) as
    | {
        access: string;
        actions: readonly { id: string }[];
        content: { facts: readonly { label: string; value: string }[]; rows?: readonly unknown[] } | null;
      }
    | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.core = [templateAssignment('core', 'core.member')!];
  state.crew = crew('owner');
  state.resolved = 0;
  reads.getPerson.mockResolvedValue({ person: person('shown'), activity: [] });
  reads.readPersonSchedule.mockResolvedValue({
    personId: PERSON,
    siteId: 'site-1',
    today: '2026-12-23',
    weeks: [
      {
        shifts: [shift('s-0', '2026-12-21'), shift('s-1', '2026-12-23'), shift('s-2', '2026-12-24', true)],
        outDays: ['2026-12-24'],
      },
      {
        shifts: ['28', '29', '30', '31'].map((day) => shift(`s-${day}`, `2026-12-${day}`)),
        outDays: [],
      },
    ],
  });
  reads.readPersonAttendance.mockResolvedValue({
    events: [],
    counts: { late: 2, earlyOut: 1, noShow: 0, calledOut: 3, total: 6 },
    from: '2026-09-25',
    to: '2026-12-23',
    canEdit: true,
  });
  reads.getAgency.mockResolvedValue({
    agency: {
      id: VENDOR,
      name: 'Staff Now',
      email: 'desk@staffnow.example',
      phone: null,
      notes: 'Net 30',
      kinds: ['temp_agency', 'supplier'],
      activePeople: 4,
      pendingSubmissions: 1,
      canEdit: true,
      canArchive: false,
      sharedWith: ['supplier'],
    },
    people: [],
    links: [],
    submissions: [],
    sites: [],
    lastApproved: null,
  });
});

describe('the employee panel in Crew', () => {
  it('shows every section Crew can read, with the manage action, at full access', async () => {
    const panel = await personPanel(ctx, PERSON);
    expect(panel.subject).toEqual({ kind: 'employee', name: 'Maria Lopez', code: '1002', status: 'Active' });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['core.employee.overview', 'full', []],
      ['crew.employee.schedule', 'full', ['manage']],
      ['crew.employee.attendance', 'full', []],
      ['crew.employee.pay', 'full', []],
    ]);
    expect(section(panel, 'core.employee.overview')!.content!.facts).toEqual([
      { label: 'Name', value: 'Maria Lopez' },
      { label: 'Number', value: '1002' },
      { label: 'Kind', value: 'Employee' },
      { label: 'Status', value: 'Active' },
      { label: 'Home site', value: 'Main' },
      { label: 'Start date', value: 'Mar 2, 2026' },
    ]);
    expect(section(panel, 'crew.employee.schedule')!.content).toEqual({
      href: `/people/${PERSON}?tab=schedule`,
      facts: [
        { label: 'Upcoming shifts', value: '6' },
        { label: 'Days out', value: '1' },
      ],
      rows: [
        { id: 's-1', title: 'Dec 23, 2026 · 6:00 AM to 2:30 PM', detail: 'Main · Kitting line 1' },
        { id: 's-2', title: 'Dec 24, 2026 · 6:00 AM to 2:30 PM', detail: 'Main · Kitting line 1 · Out' },
        { id: 's-28', title: 'Dec 28, 2026 · 6:00 AM to 2:30 PM', detail: 'Main · Kitting line 1' },
        { id: 's-29', title: 'Dec 29, 2026 · 6:00 AM to 2:30 PM', detail: 'Main · Kitting line 1' },
        { id: 's-30', title: 'Dec 30, 2026 · 6:00 AM to 2:30 PM', detail: 'Main · Kitting line 1' },
      ],
    });
    expect(section(panel, 'crew.employee.attendance')!.content!.facts).toEqual([
      { label: 'Days counted', value: 'Sep 25, 2026 to Dec 23, 2026' },
      { label: 'Late', value: '2' },
      { label: 'Left early', value: '1' },
      { label: 'No call, no show', value: '0' },
      { label: 'Called out', value: '3' },
    ]);
    expect(section(panel, 'crew.employee.pay')!.content!.facts).toEqual([
      { label: 'Pay type', value: 'Hourly' },
      { label: 'Overtime exempt', value: 'No' },
      { label: 'Wage per hour', value: '$19.50' },
    ]);
  });

  it('shows no section of Pulse or Projects: neither has a read by person yet', async () => {
    const shown = ids(await personPanel(ctx, PERSON));
    expect(shown).not.toContain('pulse.employee.labor');
    expect(shown).not.toContain('projects.employee.work');
  });

  it('a view only Crew shows read only sections with no action', async () => {
    state.access = { ...FULL, crew: 'read_only' };
    const panel = await personPanel(ctx, PERSON);
    const schedule = section(panel, 'crew.employee.schedule')!;
    expect([schedule.access, schedule.actions]).toEqual(['read_only', []]);
    expect(section(panel, 'crew.employee.pay')!.access).toBe('read_only');
    expect(section(panel, 'core.employee.overview')!.access).toBe('full');
  });

  it('a locked Crew adds no Crew section and none of them is read', async () => {
    state.access = { ...FULL, crew: 'locked' };
    expect(ids(await personPanel(ctx, PERSON))).toEqual(['core.employee.overview']);
    expect(reads.readPersonSchedule).not.toHaveBeenCalled();
    expect(reads.readPersonAttendance).not.toHaveBeenCalled();
  });

  it('a reader without the permission does not get the section, and it is never read', async () => {
    state.crew = crew('viewer');
    reads.getPerson.mockResolvedValue({ person: person('hidden'), activity: [] });
    const viewer = await personPanel(ctx, PERSON);
    expect(ids(viewer)).toEqual(['core.employee.overview', 'crew.employee.schedule']);
    expect(section(viewer, 'crew.employee.schedule')!.actions).toEqual([]);
    expect(reads.readPersonAttendance).not.toHaveBeenCalled();

    state.crew = crew('supervisor', ['site-1']);
    expect(ids(await personPanel(ctx, PERSON))).toEqual([
      'core.employee.overview',
      'crew.employee.schedule',
      'crew.employee.attendance',
    ]);
  });

  it('a reader with no Crew role gets no Crew section', async () => {
    state.crew = crew('none');
    expect(ids(await personPanel(ctx, PERSON))).toEqual(['core.employee.overview']);
    expect(reads.readPersonSchedule).not.toHaveBeenCalled();
  });

  it('a supervisor of another site gets no Crew section for this person', async () => {
    state.crew = crew('supervisor', ['site-9']);
    expect(ids(await personPanel(ctx, PERSON))).toEqual(['core.employee.overview']);
    expect(reads.readPersonSchedule).not.toHaveBeenCalled();
  });

  it('a reader with no Core membership does not get the overview', async () => {
    state.core = [];
    expect(ids(await personPanel(ctx, PERSON))).not.toContain('core.employee.overview');
  });

  it('pay the people read hid is not shown, whatever the role says', async () => {
    reads.getPerson.mockResolvedValue({ person: person('hidden'), activity: [] });
    const panel = await personPanel(ctx, PERSON);
    expect(ids(panel)).not.toContain('crew.employee.pay');
    expect(JSON.stringify(panel)).not.toMatch(/wage|19\.50|Pay type/i);
  });

  it('a person the scoped read does not find is not found, and nothing is resolved', async () => {
    reads.getPerson.mockRejectedValue(Object.assign(new Error('That person'), { code: 'NOT_FOUND' }));
    await expect(personPanel(ctx, PERSON)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(state.resolved).toBe(0);
    expect(reads.readPersonSchedule).not.toHaveBeenCalled();
  });

  it('a failed read keeps the section, with no content and no action', async () => {
    reads.readPersonSchedule.mockRejectedValue(new Error('boom'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const panel = await personPanel(ctx, PERSON);
    const schedule = section(panel, 'crew.employee.schedule')!;
    expect([schedule.content, schedule.actions]).toEqual([null, []]);
    expect(section(panel, 'crew.employee.attendance')!.content).not.toBeNull();
    error.mockRestore();
  });
});

describe('the vendor panel of an agency in Crew', () => {
  it('shows the Core overview from what the agency read gave', async () => {
    const panel = await agencyPanel(ctx, VENDOR);
    expect(panel.subject).toEqual({ kind: 'vendor', name: 'Staff Now' });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions])).toEqual([
      ['core.vendor.overview', 'full', []],
    ]);
    expect(panel.sections[0]!.content).toEqual({
      facts: [
        { label: 'Name', value: 'Staff Now' },
        { label: 'Email', value: 'desk@staffnow.example' },
        { label: 'Active people', value: '4' },
        { label: 'Also a vendor for', value: 'supplier' },
      ],
    });
    // Notes are for the people who run the agency in Crew, not a fact of the shared panel.
    expect(JSON.stringify(panel)).not.toContain('Net 30');
  });

  it('shows no purchasing or payables section: neither has a read by vendor yet', async () => {
    const shown = ids(await agencyPanel(ctx, VENDOR));
    expect(shown).not.toContain('wms.vendor.purchasing');
    expect(shown).not.toContain('ledger.vendor.payables');
  });

  it('a reader with no Core membership gets no section', async () => {
    state.core = [];
    expect(ids(await agencyPanel(ctx, VENDOR))).toEqual([]);
  });

  it('an agency the read does not find is not found, and nothing is resolved', async () => {
    reads.getAgency.mockRejectedValue(Object.assign(new Error('That agency'), { code: 'NOT_FOUND' }));
    await expect(agencyPanel(ctx, VENDOR)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(state.resolved).toBe(0);
  });

  it('a reader the agency read refuses is refused, and nothing is resolved', async () => {
    reads.getAgency.mockRejectedValue(Object.assign(new Error('No'), { code: 'FORBIDDEN' }));
    await expect(agencyPanel(ctx, VENDOR)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(state.resolved).toBe(0);
  });
});
