/**
 * Phase 8 against the local database (docs/crew/SPEC.md 8, 12 Phase 8): a crew-only workspace sees
 * every sibling app as not on the plan, every reader answers `available: false` and Sync skips; with
 * Pulse here, Sync links the Crew site to the Pulse site by code and mirrors the labor classes, a
 * second run changes nothing, a class archived in Pulse is archived in Crew, and the site map refuses
 * a Pulse site that is not this workspace's. Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { ensureSetup } from '@/server/domain/settings';

const flags = vi.hoisted(() => ({ crewOnly: new Set<string>() }));
vi.mock('@/server/entitlements', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/entitlements')>();
  return {
    ...real,
    orgSiblingFlags: async (orgId: string) => (flags.crewOnly.has(orgId) ? { crm: false, wms: false, projects: false, pulse: false } : real.orgSiblingFlags(orgId)),
  };
});

const { readConnectedApps, linkSite } = await import('./connected-apps');
const readers = await import('./readers');
const { resetSiblingCache, siblingStates, siblingTableExists } = await import('./sibling');
const { syncNow } = await import('./sync');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const pulseHere = ready && (await siblingTableExists('pulse.labor_classes'));
const TZ = 'America/New_York';
const RANGE = { from: '2026-12-01', to: '2026-12-14' };

describe.skipIf(!ready)('a crew-only workspace', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('crew-only');
    flags.crewOnly.add(org.orgId);
    owner = await org.member('owner', 'Crew Only Owner');
    await ensureSetup(owner.orgId, { timezone: TZ });
    resetSiblingCache();
  });
  afterAll(async () => {
    flags.crewOnly.delete(org.orgId);
    await org.destroy();
  });

  it('sees every sibling app as not on the plan', async () => {
    const states = await siblingStates(org.orgId);
    for (const app of ['pulse', 'projects', 'wms', 'crm'] as const) expect(states[app].state).toBe('not_on_plan');
    const page = await readConnectedApps(owner);
    expect(page.apps.map((app) => app.state)).toEqual(['not_on_plan', 'not_on_plan', 'not_on_plan', 'not_on_plan']);
    expect(page.pulseSites).toBeNull();
    expect(page.wmsWarehouses).toBeNull();
    expect(page.wmsUsers).toBeNull();
  });

  it('gets available false from every reader', async () => {
    const off = { available: false, reason: 'not_connected' };
    expect(await readers.readPulseSetup(org.orgId)).toEqual(off);
    expect(await readers.readLoadedRate({ orgId: org.orgId, userId: owner.userId }, { laborClassId: null, pulseSiteId: null, date: RANGE.from })).toEqual(off);
    expect(await readers.readIndirectShare(org.orgId, { ...RANGE, pulseSiteId: null })).toEqual(off);
    expect(await readers.readPlannedBuilds(org.orgId, RANGE)).toEqual(off);
    expect(await readers.readWmsSetup(org.orgId)).toEqual(off);
    expect(await readers.readWmsWork(org.orgId, RANGE)).toEqual(off);
    expect(await readers.readWonDeals(org.orgId, RANGE)).toEqual(off);
    expect((await readers.readPulsePaces(org.orgId, [randomUUID()])).size).toBe(0);
    expect(await readers.readFloorJobs(org.orgId, randomUUID())).toEqual([]);
  });

  it('skips Sync now for every app and changes nothing', async () => {
    const results = await syncNow(owner, 'all');
    expect(results.map((result) => result.status)).toEqual(['skipped', 'skipped', 'skipped', 'skipped']);
    expect(await org.query('select 1 from crew.sync_runs where org_id = $1', [org.orgId])).toHaveLength(0);
  });
});

describe.skipIf(!pulseHere)('with Pulse in the workspace', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let crewSite: string;
  const pulseSite = randomUUID();
  const pickers = randomUUID();
  const temps = randomUUID();

  beforeAll(async () => {
    org = await createTestOrg('crew-sync');
    owner = await org.member('owner', 'Sync Owner');
    crewSite = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await org.query('insert into pulse.sites (id, org_id, code, name, timezone) values ($1, $2, $3, $4, $5)', [pulseSite, org.orgId, 'main', 'Main floor', TZ]);
    await org.query('insert into pulse.labor_classes (id, org_id, code, name, kind) values ($1, $2, $3, $4, $5), ($6, $2, $7, $8, $9)', [pickers, org.orgId, 'PICK', 'Pickers', 'employee', temps, 'TEMP', 'Agency temps', 'temp_agency']);
    resetSiblingCache();
  });
  afterAll(async () => {
    await org.query('delete from crew.labor_classes where org_id = $1', [org.orgId]);
    await org.query('delete from pulse.labor_classes where org_id = $1', [org.orgId]);
    await org.query('delete from pulse.sites where org_id = $1', [org.orgId]);
    await org.destroy();
  });

  it('links the site by code and mirrors the classes, then a second run changes nothing', async () => {
    const [first] = await syncNow(owner, 'pulse');
    expect(first).toMatchObject({ app: 'pulse', status: 'ok', created: 2, updated: 1 });
    const [site] = await org.query<{ pulse_site_id: string }>('select pulse_site_id from crew.sites where org_id = $1 and id = $2', [org.orgId, crewSite]);
    expect(site?.pulse_site_id).toBe(pulseSite);
    const classes = await org.query<{ code: string; kind: string; source: string; pulse_labor_class_id: string }>(
      'select code, kind, source, pulse_labor_class_id from crew.labor_classes where org_id = $1 and deleted_at is null and archived_at is null order by code',
      [org.orgId],
    );
    expect(classes).toEqual([
      { code: 'PICK', kind: 'employee', source: 'pulse', pulse_labor_class_id: pickers },
      { code: 'TEMP', kind: 'temp_agency', source: 'pulse', pulse_labor_class_id: temps },
    ]);
    const [again] = await syncNow(owner, 'pulse');
    expect(again).toMatchObject({ status: 'ok', created: 0, updated: 0, removed: 0 });
    const page = await readConnectedApps(owner);
    expect(page.apps.find((app) => app.app === 'pulse')).toMatchObject({ state: 'connected', lastStatus: 'ok', syncing: false });
    expect(page.sites[0]).toMatchObject({ siteId: crewSite, pulseSiteId: pulseSite });
  });

  it('archives a class Pulse archived', async () => {
    await org.query('update pulse.labor_classes set archived_at = now() where org_id = $1 and id = $2', [org.orgId, temps]);
    const [run] = await syncNow(owner, 'pulse');
    expect(run).toMatchObject({ status: 'ok', removed: 1 });
    const live = await org.query('select code from crew.labor_classes where org_id = $1 and archived_at is null and deleted_at is null', [org.orgId]);
    expect(live).toEqual([{ code: 'PICK' }]);
  });

  it('refuses a Pulse site from outside this workspace and clears a link on null', async () => {
    let refused: unknown = null;
    try {
      await linkSite(owner, { siteId: crewSite, pulseSiteId: randomUUID(), wmsWarehouseId: null });
    } catch (error) {
      refused = error;
    }
    expect(isDomainError(refused)).toBe(true);
    await linkSite(owner, { siteId: crewSite, pulseSiteId: null, wmsWarehouseId: null });
    const [site] = await org.query<{ pulse_site_id: string | null }>('select pulse_site_id from crew.sites where org_id = $1 and id = $2', [org.orgId, crewSite]);
    expect(site?.pulse_site_id).toBeNull();
  });
});
