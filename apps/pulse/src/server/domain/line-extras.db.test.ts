/**
 * Scrap, Rework and Overtime on a job a program feeds (fix F-27), against the local database.
 * Skipped with no database (CI runs it).
 *
 *  - On a job Projects does not feed, a person logs Scrap, Rework and Overtime as before.
 *  - On a fed job (a build mirror, or a build mirror plus the warehouse bill), a new or higher
 *    value is refused with the field named; a value already saved stays and may be lowered.
 *  - The entry list carries where units come from, so Edit hides those fields on a fed job.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { lineExtrasRefusal } from '@/lib/line-extras';
import type { DomainContext } from './_shared';
import { TYPED_UNITS_FROM_WAREHOUSE, TYPED_UNITS_REFUSED } from './program-feed';
import { createClient, createJob, getLogGrid, listProduction, saveProductionEntry } from './test-exports';

const ready = await databaseReady();
const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!ready)('Scrap, Rework and Overtime on fed jobs', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let plain: { id: string; number: string };
  let fed: { id: string; number: string };
  let billFed: { id: string; number: string };
  let savedBefore: { id: string; version: number };

  const mirrorBuild = (jobId: string) =>
    org.query(
      `insert into pulse.job_links (org_id, job_id, target_type, target_id, cached_title, meta) values ($1, $2, 'pm_build', $3, 'BTGC2 build', $4::jsonb)`,
      [org.orgId, jobId, randomUUID(), JSON.stringify({ key: 'BTGC2-B1', programKey: 'BTGC2' })],
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-line-extras');
    owner = await org.member('owner', 'Extras Owner');
    const client = await createClient(owner, { name: 'Bright Threads' });
    const make = async (name: string) => {
      const job = await createJob(owner, {
        name,
        clientId: client.id,
        status: 'active',
        kind: 'ongoing',
        unitPrice: '1.0000',
        startDate: day,
      });
      return { id: job.id, number: job.number };
    };
    plain = await make('Pick and pack');
    fed = await make('Kit builds');
    billFed = await make('Fulfillment program');
    // A line logged before the program fed the job: its Overtime and Scrap stay.
    const before = await saveProductionEntry(owner, {
      jobId: billFed.id,
      workDate: day,
      headcount: '2',
      hours: '8',
      overtimeHours: '2',
      unitsScrap: '3',
    });
    savedBefore = { id: before.entry.id, version: before.entry.version };
    await mirrorBuild(fed.id);
    await mirrorBuild(billFed.id);
    await org.query(`update pulse.jobs set revenue_source = 'wms_bill' where id = $1`, [billFed.id]);
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('a job Projects does not feed takes Scrap, Rework and Overtime as before', async () => {
    const saved = await saveProductionEntry(owner, {
      jobId: plain.id,
      workDate: day,
      unitsGood: '100',
      unitsScrap: '2',
      unitsRework: '1',
      headcount: '2',
      hours: '6',
      overtimeHours: '1',
    });
    expect(saved.entry).toMatchObject({
      unitsScrap: expect.stringMatching(/^2/),
      overtimeHours: expect.stringMatching(/^1/),
    });
  });

  it('refuses new Scrap, Rework or Overtime on a fed job and names the fields', async () => {
    for (const job of [fed, billFed]) {
      const attempt = saveProductionEntry(owner, {
        jobId: job.id,
        workDate: day,
        shift: 'night',
        headcount: '1',
        hours: '4',
        unitsRework: '2',
        overtimeHours: '1',
      });
      await expect(attempt).rejects.toThrow(lineExtrasRefusal(['unitsRework', 'overtimeHours']));
      await expect(attempt).rejects.toMatchObject({
        fields: {
          unitsRework: expect.anything(),
          overtimeHours: expect.anything(),
        },
      });
    }
    // Hours and crew still go on.
    const hours = await saveProductionEntry(owner, {
      jobId: fed.id,
      workDate: day,
      shift: 'night',
      headcount: '1',
      hours: '4',
    });
    expect(Number(hours.entry.hours)).toBe(4);
  });

  it('keeps a saved value on a fed job: unchanged or lowered saves, raised is refused', async () => {
    const kept = await saveProductionEntry(owner, {
      id: savedBefore.id,
      jobId: billFed.id,
      workDate: day,
      version: savedBefore.version,
      note: 'Crew of two',
    });
    expect(Number(kept.entry.overtimeHours)).toBe(2);
    expect(Number(kept.entry.unitsScrap)).toBe(3);
    const lowered = await saveProductionEntry(owner, {
      id: savedBefore.id,
      jobId: billFed.id,
      workDate: day,
      version: kept.entry.version,
      overtimeHours: '1',
    });
    expect(Number(lowered.entry.overtimeHours)).toBe(1);
    await expect(
      saveProductionEntry(owner, {
        id: savedBefore.id,
        jobId: billFed.id,
        workDate: day,
        version: lowered.entry.version,
        unitsScrap: '9',
      }),
    ).rejects.toThrow(lineExtrasRefusal(['unitsScrap']));
  });

  it('the entry list and the grid say where units come from, so both hide the fields', async () => {
    const entries = await listProduction(owner, { from: day, to: day });
    const of = (jobId: string) => entries.find((entry) => entry.jobId === jobId);
    expect(of(plain.id)?.unitsFrom).toBeNull();
    expect(of(fed.id)?.unitsFrom).toBe(TYPED_UNITS_REFUSED);
    expect(of(billFed.id)?.unitsFrom).toBe(TYPED_UNITS_FROM_WAREHOUSE);
    const grid = await getLogGrid(owner, { date: day });
    expect(grid.rows.find((row) => row.jobNumber === billFed.number)?.unitsFrom).toBe(
      TYPED_UNITS_FROM_WAREHOUSE,
    );
    expect(grid.rows.find((row) => row.jobNumber === plain.number)?.unitsFrom).toBeNull();
  });
});
