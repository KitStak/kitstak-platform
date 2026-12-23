/**
 * The employee and vendor panels against the local database (UX-09, T-25): the record is found only inside
 * the reader's organization and reach, the plan, switches and Core role are read under the database guard,
 * and pay shows only to a reader the people read shows it to. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { createAgency } from '@/server/domain/agencies';
import { createPerson } from '@/server/domain/people';
import { setMemberRole } from '@/server/domain/roles';
import { ensureSetup } from '@/server/domain/settings';
import { createSite } from '@/server/domain/sites';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { personPanel } from './employee';
import { agencyPanel } from './vendor';
import { coreAssignments } from './viewer';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';
const ids = (panel: { sections: readonly { id: string }[] }) => panel.sections.map((s) => s.id);

describe.skipIf(!ready)('Crew entity panels', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let supervisor: DomainContext;
  let elsewhere: DomainContext;
  let stranger: DomainContext;
  let personId: string;
  let vendorId: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-panel');
    other = await createTestOrg('crew-panel-other');
    owner = await org.member('owner', 'Panel Owner');
    viewer = await org.member('member', 'Panel Viewer');
    supervisor = await org.member('member', 'Panel Supervisor');
    elsewhere = await org.member('member', 'Panel Other Supervisor');
    stranger = await other.member('owner', 'Panel Stranger');
    const site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await ensureSetup(stranger.orgId, { timezone: TZ });
    const otherSite = (await createSite(owner, { code: 'KS8', name: 'KS8', timezone: TZ, weekStart: 0 })).id;
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: elsewhere.userId, role: 'supervisor', siteIds: [otherSite] });
    personId = (
      await createPerson(
        owner,
        { number: '8801', firstName: 'Rosa', lastName: 'Delgado', homeSiteId: site },
        { pay: { payType: 'hourly', wageCents: 2125 } },
      )
    ).id;
    vendorId = (await createAgency(owner, { name: 'Panel Staffing', email: 'desk@panel.example' })).id;
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('shows an owner every section Crew reads, with pay', async () => {
    const panel = await personPanel(owner, personId);
    expect(panel.subject).toEqual({ kind: 'employee', name: 'Rosa Delgado', code: '8801', status: 'Active' });
    expect(ids(panel)).toEqual([
      'core.employee.overview',
      'crew.employee.schedule',
      'crew.employee.attendance',
      'crew.employee.pay',
    ]);
    expect(panel.sections.every((section) => section.content !== null)).toBe(true);
    expect(panel.sections.find((s) => s.id === 'crew.employee.pay')!.content!.facts).toContainEqual({
      label: 'Wage per hour',
      value: '$21.25',
    });
    expect(panel.sections.find((s) => s.id === 'crew.employee.schedule')!.actions.map((a) => a.id)).toEqual([
      'manage',
    ]);
  });

  it('shows a viewer the schedule only, and no pay anywhere in the answer', async () => {
    const panel = await personPanel(viewer, personId);
    expect(ids(panel)).toEqual(['core.employee.overview', 'crew.employee.schedule']);
    expect(panel.sections.every((section) => section.actions.length === 0)).toBe(true);
    expect(JSON.stringify(panel)).not.toMatch(/21\.25|Wage|Pay type/);
  });

  it('shows the supervisor of the site attendance but not pay', async () => {
    const panel = await personPanel(supervisor, personId);
    expect(ids(panel)).toEqual([
      'core.employee.overview',
      'crew.employee.schedule',
      'crew.employee.attendance',
    ]);
    expect(panel.sections.every((section) => section.content !== null)).toBe(true);
  });

  it('does not find a person outside the reader sites or in another organization', async () => {
    await expect(personPanel(elsewhere, personId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(personPanel(stranger, personId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(personPanel(owner, 'not-an-id')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('shows the agency overview to a reader who manages people', async () => {
    const panel = await agencyPanel(owner, vendorId);
    expect(panel.subject).toEqual({ kind: 'vendor', name: 'Panel Staffing' });
    expect(ids(panel)).toEqual(['core.vendor.overview']);
    expect(panel.sections[0]!.content!.facts).toEqual([
      { label: 'Name', value: 'Panel Staffing' },
      { label: 'Email', value: 'desk@panel.example' },
      { label: 'Active people', value: '0' },
    ]);
  });

  it('refuses the agency to a viewer and does not find it from another organization', async () => {
    await expect(agencyPanel(viewer, vendorId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(agencyPanel(stranger, vendorId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reads the plan: with no plan rows and no allow all switch, only the Core section is left', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    clearEntitlementsCache(org.orgId);
    try {
      expect(ids(await personPanel(owner, personId))).toEqual(['core.employee.overview']);
    } finally {
      vi.unstubAllEnvs();
      clearEntitlementsCache(org.orgId);
    }
  });

  it('reads the Core role rows once the organization is on Core roles, not the membership', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core');
    const grant = [org.orgId, owner.userId];
    try {
      // The membership still says owner, but no Core role is left: no Core section.
      expect(ids(await personPanel(owner, personId))).not.toContain('core.employee.overview');
      await org.query(
        "insert into core.member_roles (org_id, user_id, app, template) values ($1, $2, 'core', 'core.admin')",
        grant,
      );
      expect(ids(await personPanel(owner, personId))).toContain('core.employee.overview');
    } finally {
      vi.unstubAllEnvs();
      await org.query(
        "delete from core.member_roles where org_id = $1 and user_id = $2 and app = 'core'",
        grant,
      );
    }
  });

  it('reads the Core role from the membership, and a suspended one grants nothing', async () => {
    const who = { orgId: org.orgId, userId: viewer.userId };
    const roles = () => withOrg(org.orgId, () => coreAssignments(who));
    expect((await roles()).map((a) => a.role)).toEqual(['core.member']);
    await org.query('update core.member set role = $1 where organization_id = $2 and user_id = $3', [
      'deactivated:member',
      org.orgId,
      viewer.userId,
    ]);
    try {
      expect(await roles()).toEqual([]);
    } finally {
      await org.query('update core.member set role = $1 where organization_id = $2 and user_id = $3', [
        'member',
        org.orgId,
        viewer.userId,
      ]);
    }
    // Another organization's membership is never this one's.
    expect(
      await withOrg(org.orgId, () => coreAssignments({ orgId: org.orgId, userId: stranger.userId })),
    ).toEqual([]);
  });
});
