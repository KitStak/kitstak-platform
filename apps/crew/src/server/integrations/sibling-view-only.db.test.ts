/**
 * The sibling rule end to end against the local database (CR-4, F-127), with Pulse in the workspace
 * at each access level (mocked through `orgSiblingLevels`, decided by the real `siblingLevel`):
 *
 *   - full: Pulse is connected, syncs and links the site.
 *   - view only: Connected apps shows Pulse as View only with the current site link and the Pulse
 *     sites, read only. Sync skips, a new Pulse site link is refused with the view only sentence,
 *     the WMS side of the same site can still change, the Pulse link can still be cleared, and
 *     "Use my last 90 days" stays hidden.
 *   - locked: Pulse shows as not on the plan, with no Pulse sites and nothing read.
 *
 * Crew's own access stays full throughout: jobs that write still ask `jobMayRun` (F-122).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModuleAccess } from '@kitstak/entitlements';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { ensureSetup } from '@/server/domain/settings';

const mocks = vi.hoisted(() => ({ pulse: new Map<string, ModuleAccess>() }));
vi.mock('@/server/entitlements', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/entitlements')>();
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    ...real,
    orgSiblingLevels: async (...args: Parameters<typeof real.orgSiblingLevels>) => {
      const [orgId, modules, use] = args;
      const pulse = mocks.pulse.get(orgId);
      if (!pulse) return real.orgSiblingLevels(...args);
      // Pulse at the level under test; every other sibling locked, so only Pulse is in play.
      return Object.fromEntries(
        modules.map((app) => [app, siblingLevel(app === 'pulse' ? pulse : 'locked', use)]),
      );
    },
  };
});

const { withOrg } = await import('@/server/db/scope');
const { crewSetupSignals } = await import('./setup');
const { readConnectedApps, linkSite } = await import('./connected-apps');
const { resetSiblingCache, siblingStates, siblingTableExists } = await import('./sibling');
const { syncNow } = await import('./sync');
const { readIndirectFromPulse, readPlanPage } = await import('@/server/domain/plan');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const pulseHere = ready && (await siblingTableExists('pulse.labor_classes'));
const TZ = 'America/Chicago';

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}

describe.skipIf(!pulseHere)('Crew with Pulse at full, view only and locked', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let crewSite: string;
  const mainSite = randomUUID();
  const otherSite = randomUUID();

  beforeAll(async () => {
    org = await createTestOrg('crew-sibling');
    owner = await org.member('owner', 'Sibling Owner');
    crewSite = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await org.query(
      'insert into pulse.sites (id, org_id, code, name, timezone) values ($1, $2, $3, $4, $5), ($6, $2, $7, $8, $5)',
      [mainSite, org.orgId, 'main', 'Main floor', TZ, otherSite, 'dock', 'Dock'],
    );
    await org.query(
      'insert into pulse.labor_classes (id, org_id, code, name, kind) values ($1, $2, $3, $4, $5)',
      [randomUUID(), org.orgId, 'PICK', 'Pickers', 'employee'],
    );
    mocks.pulse.set(org.orgId, 'full');
    resetSiblingCache();
  });
  afterAll(async () => {
    mocks.pulse.delete(org.orgId);
    await org.query('delete from crew.labor_classes where org_id = $1', [org.orgId]);
    await org.query('delete from pulse.labor_classes where org_id = $1', [org.orgId]);
    await org.query('delete from pulse.sites where org_id = $1', [org.orgId]);
    await org.destroy();
  });

  it('full: Pulse is connected and the sync links the site', async () => {
    mocks.pulse.set(org.orgId, 'full');
    expect((await withOrg(org.orgId, () => crewSetupSignals(org.orgId)))?.crew_connect).toBe(false);
    const [run] = await syncNow(owner, 'pulse');
    expect(run).toMatchObject({ app: 'pulse', status: 'ok' });
    const page = await readConnectedApps(owner);
    expect(page.apps.find((app) => app.app === 'pulse')?.state).toBe('connected');
    expect(page.pulseReadOnly).toBe(false);
    expect(page.sites[0]).toMatchObject({ siteId: crewSite, pulseSiteId: mainSite });
    expect((await readPlanPage(owner)).pulseConnected).toBe(true);
  });

  it('view only: shows Pulse and the site link read only, and changes nothing through it', async () => {
    mocks.pulse.set(org.orgId, 'read_only');
    expect((await withOrg(org.orgId, () => crewSetupSignals(org.orgId)))?.crew_connect).toBe(false);
    expect((await siblingStates(org.orgId)).pulse.state).toBe('not_on_plan');
    expect((await siblingStates(org.orgId, 'read')).pulse).toMatchObject({
      state: 'connected',
      readOnly: true,
    });

    const page = await readConnectedApps(owner);
    expect(page.apps.find((app) => app.app === 'pulse')?.state).toBe('view_only');
    expect(page.apps.filter((app) => app.app !== 'pulse').map((app) => app.state)).toEqual([
      'not_on_plan',
      'not_on_plan',
      'not_on_plan',
    ]);
    expect(page.pulseReadOnly).toBe(true);
    expect(page.pulseSites?.map((site) => site.value).sort()).toEqual([mainSite, otherSite].sort());
    expect(page.sites[0]).toMatchObject({ siteId: crewSite, pulseSiteId: mainSite });

    const runsBefore = await org.query('select id from crew.sync_runs where org_id = $1', [org.orgId]);
    const [sync] = await syncNow(owner, 'pulse');
    expect(sync).toMatchObject({ status: 'skipped' });
    expect(await org.query('select id from crew.sync_runs where org_id = $1', [org.orgId])).toHaveLength(
      runsBefore.length,
    );

    const refused = await refusal(() =>
      linkSite(owner, { siteId: crewSite, pulseSiteId: otherSite, wmsWarehouseId: null }),
    );
    expect(isDomainError(refused)).toBe(true);
    expect((refused as Error).message).toBe(
      'KitStak Pulse is view only right now, so this link can be cleared but not changed. Pick a plan in the Portal to change it.',
    );
    // The unchanged Pulse link is not checked, so the other side of the site can still be saved.
    await linkSite(owner, { siteId: crewSite, pulseSiteId: mainSite, wmsWarehouseId: null });
    const [site] = await org.query<{ pulse_site_id: string | null }>(
      'select pulse_site_id from crew.sites where org_id = $1 and id = $2',
      [org.orgId, crewSite],
    );
    expect(site?.pulse_site_id).toBe(mainSite);
    // Clearing the Pulse link only changes Crew's own row, so it works while Pulse is view only.
    await linkSite(owner, { siteId: crewSite, pulseSiteId: null, wmsWarehouseId: null });
    const [cleared] = await org.query<{ pulse_site_id: string | null }>(
      'select pulse_site_id from crew.sites where org_id = $1 and id = $2',
      [org.orgId, crewSite],
    );
    expect(cleared?.pulse_site_id).toBeNull();
    // Resubmitting a stale form after a clear is a new link, also in view-only mode.
    await expect(
      linkSite(owner, { siteId: crewSite, pulseSiteId: mainSite, wmsWarehouseId: null }),
    ).rejects.toThrow('view only');

    // "Use my last 90 days" fills a Crew setting from Pulse, so it stays at full access.
    expect((await readPlanPage(owner)).pulseConnected).toBe(false);
    expect(await readIndirectFromPulse(owner)).toEqual({ available: false });
  });

  it('locked: Pulse is not on the plan and nothing of it shows', async () => {
    mocks.pulse.set(org.orgId, 'locked');
    expect((await withOrg(org.orgId, () => crewSetupSignals(org.orgId)))?.crew_connect).toBe(null);
    expect((await siblingStates(org.orgId, 'read')).pulse).toMatchObject({
      state: 'not_on_plan',
      readOnly: false,
    });
    const page = await readConnectedApps(owner);
    expect(page.apps.find((app) => app.app === 'pulse')?.state).toBe('not_on_plan');
    expect(page.pulseSites).toBeNull();
    expect(page.pulseReadOnly).toBe(false);
    const refused = await refusal(() =>
      linkSite(owner, { siteId: crewSite, pulseSiteId: otherSite, wmsWarehouseId: null }),
    );
    expect((refused as Error).message).toBe('That Pulse site was not found. Sync Pulse and try again.');
  });
});
