import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements/read';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { todayInZone, type DomainContext } from './_shared';
import {
  exportPlanInputsCsv,
  readPlanPage,
  removePlanInput,
  removeSignal,
  savePlanInput,
  saveSignal,
} from './plan';
import { takePlanSnapshot } from './plan-core';
import { addImportRows, checkImport, createImportBatch } from './imports';
import { ensureSetup } from './settings';

// Resolve sibling access before a transaction occupies the only connection.
vi.hoisted(() => {
  vi.stubEnv('DB_POOL_MAX', '1');
});

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('AF-69: Crew plan after removing a sibling', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let siteId: string;
  const workDate = todayInZone('UTC');
  const input = {
    workDate,
    label: 'Crew work',
    units: '100',
    unitsPerLaborHour: '10',
    activity: 'kit_build',
  };
  let build: { id: string; version: number };
  let deal: string;
  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('plan-sources');
    owner = await org.member('owner');
    siteId = (await ensureSetup(owner.orgId, { timezone: 'UTC' })).defaultSite.id;
    await org.query(
      `insert into core.entitlements (org_id,module,status,source)
      values ($1,'projects','active','manual'),($1,'wms','active','manual'),($1,'crm','active','manual')`,
      [org.orgId],
    );
    await savePlanInput(owner, { siteId, ...input });
    build = await savePlanInput(owner, { siteId, ...input, label: 'Build' }, { source: 'projects' });
    await savePlanInput(owner, { siteId, ...input, label: 'Shipment' }, { source: 'wms' });
    deal = (
      await saveSignal(
        owner,
        { siteId, startDate: workDate, title: 'Deal', peoplePerDay: 5 },
        { source: 'crm' },
      )
    ).id;
    await org.query(
      'update crew.plan_signals set crm_deal_item_id=gen_random_uuid() where org_id=$1 and id=$2',
      [org.orgId, deal],
    );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });
  async function setStatus(status: string, modules = ['crm', 'wms', 'projects']) {
    await org.query('update core.entitlements set status=$2 where org_id=$1 and module=any($3)', [
      org.orgId,
      status,
      modules,
    ]);
    clearEntitlementsCache(org.orgId);
  }
  it('keeps manual work and the other sibling visible, then restores frozen rows after reactivation', async () => {
    await setStatus('canceled', ['projects', 'crm']);
    const page = await readPlanPage(owner);
    expect(page.days[0]!.inputs.map((row) => row.label).sort()).toEqual(['Crew work', 'Shipment']);
    expect(page.signals).toEqual([]);
    expect(page.signalMonths).toEqual([]);
    await setStatus('canceled');
    const csv = (await exportPlanInputsCsv(owner, {})).csv;
    expect(csv).toContain('Crew work');
    expect(csv).not.toMatch(/Build|Shipment/);
    await setStatus('active');
    const active = await readPlanPage(owner);
    expect(active.days[0]!.inputs).toHaveLength(3);
    expect(active.signals[0]?.id).toBe(deal);
  });
  it.each(['canceled', 'past_due'])('refuses stale edits and removals at %s', async (status) => {
    await setStatus(status);
    const missing = { code: 'NOT_FOUND' };
    await expect(savePlanInput(owner, { ...build, siteId, ...input })).rejects.toMatchObject(missing);
    await expect(removePlanInput(owner, build.id)).rejects.toMatchObject(missing);
    await expect(
      saveSignal(owner, { id: deal, version: 1, title: 'Updated', startDate: workDate }),
    ).rejects.toMatchObject(missing);
    await expect(removeSignal(owner, deal)).rejects.toMatchObject(missing);
    const page = await readPlanPage(owner);
    expect(page.days[0]!.inputs).toHaveLength(status === 'past_due' ? 3 : 1);
    expect(page.signals).toHaveLength(status === 'past_due' ? 1 : 0);
    expect(page.days[0]!.calc.hoursNeeded100).toBe(status === 'past_due' ? 3000 : 1000);
    if (status === 'past_due') {
      expect(
        page.days[0]!.inputs.filter((row) => row.readOnly)
          .map((row) => row.label)
          .sort(),
      ).toEqual(['Build', 'Shipment']);
      expect(page.signals[0]?.readOnly).toBe(true);
    }
  });

  it('excludes view-only sources from new snapshots and import matches', async () => {
    await setStatus('past_due');
    const site = { id: siteId, code: 'X', name: 'X', timezone: 'UTC', weekStart: 0, defaultTemplateId: null };
    await withOrg(org.orgId, () => takePlanSnapshot(db, org.orgId, site, workDate));
    expect(
      await org.query('select hours_needed from crew.plan_snapshots where org_id=$1', [org.orgId]),
    ).toEqual([{ hours_needed: '10.00' }]);
    const headers = ['entry_id', 'work_date', 'label', 'units'];
    const batch = await createImportBatch(owner, {
      stream: 'plan_inputs',
      fileName: 'plan.csv',
      fileSize: 200,
      headers,
      columns: headers,
    });
    await addImportRows(owner, batch.id, [
      { rowNumber: 2, cells: [build.id, workDate, 'Build', '15'] },
      { rowNumber: 3, cells: ['', workDate, 'Shipment', '12'] },
    ]);
    expect(await checkImport(owner, batch.id, { mode: 'skip' })).toMatchObject({
      error: 1,
      create: 1,
      update: 0,
    });
  });

  it('matches an active sibling on import and permits a direct edit and removal', async () => {
    await setStatus('active');
    const headers = ['entry_id', 'work_date', 'label', 'units'];
    const batch = await createImportBatch(owner, {
      stream: 'plan_inputs',
      fileName: 'plan.csv',
      fileSize: 200,
      headers,
      columns: headers,
    });
    await addImportRows(owner, batch.id, [{ rowNumber: 2, cells: ['', workDate, 'Shipment', '12'] }]);
    expect(await checkImport(owner, batch.id, { mode: 'skip' })).toMatchObject({
      error: 0,
      create: 0,
      update: 1,
    });
    const extra = await savePlanInput(
      owner,
      { siteId, ...input, label: 'New build' },
      { source: 'projects' },
    );
    await savePlanInput(owner, { siteId, ...input, ...extra, label: 'Changed build' });
    await removePlanInput(owner, extra.id);
  });
});
