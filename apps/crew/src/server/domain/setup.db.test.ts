/** Settings, the default site, upsertVendorKind, the claim step and the Phase 0 seed, against the local database. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { KITSTAK_PLAN, seedPhase0 } from '@/server/db/seed/phase0';
import { inTx, type DomainContext } from '@/server/domain/_shared';
import { freshCrewAccess } from '@/server/domain/access';
import { createPerson, getPerson } from '@/server/domain/people';
import { claimCrewOwnership, ensureSetupOnOpen, whoRunsCrew } from '@/server/domain/roles';
import { ensureSetup, listSites } from '@/server/domain/settings';
import { createSite } from '@/server/domain/sites';
import { upsertVendorKind } from '@/server/domain/vendors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('Crew setup rows', () => {
  let org: TestOrg;
  let admin: DomainContext;
  let member: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('crew-setup');
    // No org owner: the first admin may claim Crew (SPEC 3.1).
    admin = await org.member('admin', 'Setup Admin');
    member = await org.member('member', 'Setup Member');
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });

  it('makes settings and one default Main site, once', async () => {
    const first = await ensureSetup(admin.orgId, { timezone: 'America/Denver' });
    const again = await ensureSetup(admin.orgId, { timezone: 'Europe/Paris' });
    expect(first.defaultSite).toMatchObject({
      code: 'MAIN',
      name: 'Main site',
      timezone: 'America/Denver',
      isDefault: true,
      weekStart: 0,
    });
    expect(again.defaultSite.id).toBe(first.defaultSite.id);
    expect(first.settings).toMatchObject({
      defaultMemberRole: 'none',
      pinLength: 4,
      fenceMode: 'flag',
      numberPrefixTemp: 'T-',
    });
    expect(await listSites(admin.orgId)).toHaveLength(1);
  });

  it('offers the claim to the admin, not to a member, and writes an owner row', async () => {
    expect(await whoRunsCrew(member)).toMatchObject({ hasOwner: false, canClaim: false });
    expect(await whoRunsCrew(admin)).toMatchObject({ hasOwner: false, canClaim: true });
    await expect(claimCrewOwnership(member)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await claimCrewOwnership(admin)).role).toBe('owner');
    expect(await freshCrewAccess(admin)).toMatchObject({
      role: 'owner',
      source: 'explicit',
      canSeePay: true,
    });
    expect(await whoRunsCrew(member)).toMatchObject({
      hasOwner: true,
      canClaim: false,
      ownerNames: ['Setup Admin'],
    });
    const log = await org.query<{ verb: string }>(
      "select verb from crew.activity where org_id = $1 and entity_type = 'member_role'",
      [org.orgId],
    );
    expect(log.map((row) => row.verb)).toEqual(['role.changed']);
  });

  it('adds temp_agency to a vendor that already exists instead of making a second one', async () => {
    await org.query(
      "insert into core.vendors (org_id, name, kinds) values ($1, 'Brightway Staffing', '{supplier}')",
      [org.orgId],
    );
    const result = await withOrg(admin.orgId, () =>
      inTx((tx) => upsertVendorKind(tx, admin, { name: '  brightway staffing ', kind: 'temp_agency' })),
    );
    expect(result.created).toBe(false);
    expect(result.vendor.kinds).toEqual(['supplier', 'temp_agency']);
    const again = await withOrg(admin.orgId, () =>
      inTx((tx) => upsertVendorKind(tx, admin, { name: 'Brightway Staffing', kind: 'temp_agency' })),
    );
    expect(again.created).toBe(false);
    const made = await withOrg(admin.orgId, () =>
      inTx((tx) => upsertVendorKind(tx, admin, { name: 'Coastline Staffing', kind: 'temp_agency' })),
    );
    expect(made).toMatchObject({ created: true, vendor: { kinds: ['temp_agency'] } });
    expect(await org.query('select 1 from core.vendors where org_id = $1', [org.orgId])).toHaveLength(2);
  });

  it('seeds Phase 0 idempotently: two sites, Federal rules and five areas each, one default', async () => {
    const first = await seedPhase0(admin, KITSTAK_PLAN);
    const second = await seedPhase0(admin, KITSTAK_PLAN);
    expect(second).toEqual(first);
    const sites = await listSites(admin.orgId);
    expect(sites.map((site) => [site.code, site.isDefault])).toEqual([
      ['MLT1', true],
      ['KS2', false],
      ['MAIN', false],
    ]);
    const counts = await org.query<{ areas: number; rules: number }>(
      'select (select count(*)::int from crew.areas where org_id = $1) as areas, (select count(*)::int from crew.site_rules where org_id = $1) as rules',
      [org.orgId],
    );
    expect(counts[0]).toEqual({ areas: 10, rules: 2 });
  });
});

/**
 * First activation (LIFE-01): an org made in the Portal has an owner from the first day, so the
 * claim step never runs for it. The first open by someone who may manage Crew makes the default site.
 */
describe.skipIf(!ready)('Crew default site on first open', () => {
  const orgs: TestOrg[] = [];
  const makeOrg = async (label: string): Promise<TestOrg> => {
    const made = await createTestOrg(label);
    orgs.push(made);
    return made;
  };
  const open = async (ctx: DomainContext) => ensureSetupOnOpen(ctx, await freshCrewAccess(ctx));
  const settingsRows = async (org: TestOrg) =>
    (await org.query('select 1 from crew.settings where org_id = $1', [org.orgId])).length;

  afterAll(async () => {
    for (const made of orgs) await made.destroy();
  }, 120_000);

  it('a new org with an owner gets one default site on first open', async () => {
    const org = await makeOrg('crew-open-owner');
    const owner = await org.member('owner', 'Open Owner');
    // The claim is closed to this org, so nothing but the first open can make the site.
    expect(await whoRunsCrew(owner)).toMatchObject({ hasOwner: true, canClaim: false });
    await expect(claimCrewOwnership(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await listSites(owner.orgId)).toHaveLength(0);

    await open(owner);
    const sites = await listSites(owner.orgId);
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      code: 'MAIN',
      name: 'Main site',
      timezone: 'America/Chicago',
      isDefault: true,
      weekStart: 0,
    });
    expect(await settingsRows(org)).toBe(1);

    // Opening again changes nothing, and the first person lands on the default site.
    await open(owner);
    expect((await listSites(owner.orgId)).map((site) => site.id)).toEqual([sites[0]!.id]);
    const added = await createPerson(owner, { firstName: 'Ana', lastName: 'Ruiz', number: 'A1' });
    expect((await getPerson(owner, added.id)).person.homeSiteId).toBe(sites[0]!.id);
  });

  it('two first opens at once make one default site and one settings row', async () => {
    const org = await makeOrg('crew-open-race');
    const owner = await org.member('owner', 'Race Owner');
    const admin = await org.member('admin', 'Race Admin');
    await Promise.all([open(owner), open(admin), open(owner), open(admin)]);
    const rows = await org.query<{ code: string; is_default: boolean }>(
      'select code, is_default from crew.sites where org_id = $1',
      [org.orgId],
    );
    expect(rows).toEqual([{ code: 'MAIN', is_default: true }]);
    expect(await settingsRows(org)).toBe(1);
  });

  it('adds no second default to an org that already has a site', async () => {
    const org = await makeOrg('crew-open-has-site');
    const owner = await org.member('owner', 'Site Owner');
    const north = await createSite(owner, {
      code: 'N1',
      name: 'North',
      timezone: 'America/Denver',
      weekStart: 1,
    });
    await open(owner);
    expect((await listSites(owner.orgId)).map((site) => [site.id, site.isDefault])).toEqual([
      [north.id, true],
    ]);
    // Also when the only site is not the default one (a legacy org): the open leaves it alone.
    await org.query('update crew.sites set is_default = false where org_id = $1', [org.orgId]);
    await open(owner);
    expect((await listSites(owner.orgId)).map((site) => site.code)).toEqual(['N1']);
  });

  it('makes nothing for a person who may not manage Crew', async () => {
    const org = await makeOrg('crew-open-member');
    await org.member('owner', 'Away Owner');
    const member = await org.member('member', 'Plain Member');
    await open(member);
    expect(await listSites(member.orgId)).toHaveLength(0);
  });

  it('leaves an org with no owner to the claim step, which uses the time zone of the browser', async () => {
    const org = await makeOrg('crew-open-claim');
    const admin = await org.member('admin', 'Claim Admin');
    await open(admin);
    expect(await listSites(admin.orgId)).toHaveLength(0);
    await claimCrewOwnership(admin, { timezone: 'America/Denver' });
    await open(admin);
    expect((await listSites(admin.orgId)).map((site) => [site.code, site.timezone])).toEqual([
      ['MAIN', 'America/Denver'],
    ]);
  });

  it('makes the default site when roles are managed in Core, where the claim is always refused', async () => {
    const org = await makeOrg('crew-open-core');
    const admin = await org.member('admin', 'Core Admin');
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'crew','crew.admin',$3)",
      [org.orgId, admin.userId, { site: 'all' }],
    );
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      expect(await whoRunsCrew(admin)).toMatchObject({ canClaim: false });
      await expect(claimCrewOwnership(admin)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await Promise.all([open(admin), open(admin)]);
      expect((await listSites(admin.orgId)).map((site) => [site.code, site.isDefault])).toEqual([
        ['MAIN', true],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
