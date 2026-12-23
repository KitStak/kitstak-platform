/**
 * DYN-14 against the local database: Home reads a site's "Hours this week" only for a reader with
 * that site's time cards. A viewer still gets the head counts of the Today board, and no hours.
 * Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { readHome } from './home';
import { createPerson } from './people';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { createSite } from './sites';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Crew Home hours by role (DYN-14)', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let elsewhere: DomainContext;
  let viewer: DomainContext;
  let site: string;

  beforeAll(async () => {
    org = await createTestOrg('crew-home');
    owner = await org.member('owner', 'Home Owner');
    supervisor = await org.member('member', 'Home Supervisor');
    elsewhere = await org.member('member', 'Home Elsewhere');
    viewer = await org.member('member', 'Home Viewer');
    site = (await ensureSetup(owner.orgId, { timezone: 'America/New_York' })).defaultSite.id;
    const other = await createSite(owner, {
      code: 'SECOND',
      name: 'Second site',
      timezone: 'America/New_York',
      weekStart: 0,
    });
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [site] });
    await setMemberRole(owner, { userId: elsewhere.userId, role: 'supervisor', siteIds: [other.id] });
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer', siteIds: null });
    const ana = await createPerson(owner, {
      number: '1',
      firstName: 'Ana',
      lastName: 'Able',
      homeSiteId: site,
    });
    // One worked day this week, written straight to the time card table: 7 hours 30 minutes.
    const home = await readHome(owner);
    const card = home.sites.find((entry) => entry.board.siteId === site)!;
    await org.query(
      `insert into crew.time_days (org_id, person_id, work_date, site_id, week_start, worked_minutes, regular_minutes)
       values ($1, $2, $3, $4, $5, 450, 450)`,
      [org.orgId, ana.id, card.board.today, site, card.weekStart],
    );
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  const siteOf = async (ctx: DomainContext, siteId = site) =>
    (await readHome(ctx)).sites.find((entry) => entry.board.siteId === siteId);

  it('reads the worked hours for an owner and for the supervisor of the site', async () => {
    for (const ctx of [owner, supervisor]) {
      const card = await siteOf(ctx);
      expect(card?.seesHours).toBe(true);
      expect(card?.hours).toMatchObject({ workedMinutes: 450 });
    }
  });

  it('sends a viewer the head counts and no hours at all', async () => {
    const home = await readHome(viewer);
    const card = home.sites.find((entry) => entry.board.siteId === site);
    expect(card).toBeDefined();
    expect(card!.board.counts).toBeDefined();
    expect(card!.seesHours).toBe(false);
    expect(card!.hours).toBeNull();
    expect(home.sites.every((entry) => entry.hours === null)).toBe(true);
    // Nothing in what a viewer is sent holds the worked minutes.
    expect(JSON.stringify(home)).not.toContain('workedMinutes');
    expect(home.seesTimeCards).toBe(false);
    expect(home.needsFix.total).toBe(0);
    expect(home.weeksToApprove).toEqual([]);
    expect(home.attendanceWeek).toBeNull();
  });

  it('gives a supervisor of another site no card and no hours for this one', async () => {
    expect(await siteOf(elsewhere)).toBeUndefined();
  });

  it('follows a role change on the next read: no hours once a supervisor is made a viewer', async () => {
    await setMemberRole(owner, { userId: supervisor.userId, role: 'viewer', siteIds: null });
    const card = await siteOf(supervisor);
    expect(card?.seesHours).toBe(false);
    expect(card?.hours).toBeNull();
  });
});
