/** The reader's Crew roles as the entity panel resolver gets them (UX-09, T-25). */
import { describe, expect, it, vi } from 'vitest';
import { resolveRole } from '@kitstak/crew-bridge';

vi.mock('@/server/entitlements', () => ({ orgPanelAccess: vi.fn() }));
vi.mock('@/server/integrations/sibling', () => ({ siblingRows: vi.fn(), siblingDb: {} }));

const sibling = await import('@/server/integrations/sibling');
const { coreAssignments, crewRolesAnywhere, crewRolesAt } = await import('./viewer');

const WHO = { orgId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' };
const crew = (role: string, siteIds: readonly string[] | null = null) =>
  resolveRole({ explicit: { role, siteIds }, orgRole: 'member', defaultMemberRole: 'none' });

describe('Crew roles for one record', () => {
  it('keeps a supervisor to their sites', () => {
    const here = crewRolesAt(crew('supervisor', ['site-1']), 'site-1');
    expect(here.map((a) => [a.role, a.scopes])).toEqual([['crew.supervisor', { site: ['site-1'] }]]);
    expect(crewRolesAt(crew('supervisor', ['site-1']), 'site-9')).toEqual([]);
  });

  it('gives a role with every site every site, and no role nothing', () => {
    expect(crewRolesAt(crew('payroll'), 'site-1').map((a) => [a.role, a.scopes])).toEqual([
      ['crew.payroll', { site: 'all' }],
    ]);
    expect(crewRolesAt(crew('none'), 'site-1')).toEqual([]);
  });

  it('for a record at no site, a role tied to some sites counts and one tied to none does not', () => {
    expect(crewRolesAnywhere(crew('supervisor', ['site-1']))[0]!.scopes).toEqual({ site: 'all' });
    expect(crewRolesAnywhere(crew('supervisor', []))[0]!.permissions).toEqual([]);
  });
});

describe('the Core role of the reader', () => {
  const rows = (role?: string) =>
    vi.mocked(sibling.siblingRows).mockResolvedValue((role === undefined ? [] : [{ role }]) as never);

  it('reads every role of the membership', async () => {
    rows('admin,member');
    expect((await coreAssignments(WHO)).map((a) => a.role)).toEqual(['core.admin', 'core.member']);
  });

  it('grants nothing with no membership or a suspended one', async () => {
    rows();
    expect(await coreAssignments(WHO)).toEqual([]);
    rows('deactivated:admin');
    expect(await coreAssignments(WHO)).toEqual([]);
    rows('member,deactivated:admin');
    expect(await coreAssignments(WHO)).toEqual([]);
  });
});
