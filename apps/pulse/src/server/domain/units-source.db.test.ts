/**
 * Where a job's units come from (fix F-27), against the local database. Skipped with no database.
 *
 *  - On a job Projects does not feed, a person types units.
 *  - On a job Projects feeds (a build or program mirror), units come from builds: a typed unit is
 *    refused, and the Log work grid says so before anyone types.
 *  - On a fed job that takes the warehouse bill, units come from what the warehouse ships: the
 *    warehouse sync books them (it was refused as "typed" before), a person still cannot.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { TYPED_UNITS_FROM_WAREHOUSE, TYPED_UNITS_REFUSED, unitsSourceRefusal } from './program-feed';
import { createClient, createJob, getLogGrid, saveProductionEntry } from './test-exports';

const ready = await databaseReady();
const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

describe('unitsSourceRefusal', () => {
  it('lets a person type units unless Projects feeds the job, and names the source', () => {
    expect(unitsSourceRefusal(false, 'pulse')).toBeNull();
    expect(unitsSourceRefusal(false, 'wms_bill')).toBeNull();
    expect(unitsSourceRefusal(true, 'pulse')).toBe(TYPED_UNITS_REFUSED);
    expect(unitsSourceRefusal(true, 'wms_bill')).toBe(TYPED_UNITS_FROM_WAREHOUSE);
  });
});

describe.skipIf(!ready)('typed units and where units come from', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let plain: { id: string; number: string };
  let fed: { id: string; number: string };
  let billFed: { id: string; number: string };

  const mirrorBuild = (jobId: string) =>
    org.query(
      `insert into pulse.job_links (org_id, job_id, target_type, target_id, cached_title, meta) values ($1, $2, 'pm_build', $3, 'BTGC2 build', $4::jsonb)`,
      [org.orgId, jobId, randomUUID(), JSON.stringify({ key: 'BTGC2-B1', programKey: 'BTGC2' })],
    );

  beforeAll(async () => {
    org = await createTestOrg('pulse-units-source');
    owner = await org.member('owner', 'Units Owner');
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
    await mirrorBuild(fed.id);
    await mirrorBuild(billFed.id);
    await org.query(`update pulse.jobs set revenue_source = 'wms_bill' where id = $1`, [billFed.id]);
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('takes typed units on a job Projects does not feed', async () => {
    const saved = await saveProductionEntry(owner, {
      jobId: plain.id,
      workDate: day,
      unitsGood: '120',
      headcount: '2',
      hours: '6',
    });
    expect(Number(saved.entry.unitsGood)).toBe(120);
  });

  it('refuses typed units on a fed job and says where they come from', async () => {
    await expect(
      saveProductionEntry(owner, {
        jobId: fed.id,
        workDate: day,
        unitsGood: '50',
        headcount: '1',
        hours: '2',
      }),
    ).rejects.toThrow(TYPED_UNITS_REFUSED);
    await expect(
      saveProductionEntry(owner, {
        jobId: billFed.id,
        workDate: day,
        unitsGood: '50',
        headcount: '1',
        hours: '2',
      }),
    ).rejects.toThrow(TYPED_UNITS_FROM_WAREHOUSE);
    // Hours and crew still go on the fed job.
    const hours = await saveProductionEntry(owner, {
      jobId: fed.id,
      workDate: day,
      unitsGood: '0',
      headcount: '1',
      hours: '2',
    });
    expect(Number(hours.entry.hours)).toBe(2);
  });

  it('books what the warehouse shipped on a fed job that takes the warehouse bill', async () => {
    const sync: DomainContext = { ...owner, actorKind: 'integration' };
    const saved = await saveProductionEntry(sync, {
      jobId: billFed.id,
      workDate: day,
      unitsGood: '75',
      hours: '0',
      hoursConfirmed: false,
      source: 'wms',
      sourceRef: `wms:shipped:${randomUUID()}:${day}`,
    });
    expect(Number(saved.entry.unitsGood)).toBe(75);
  });

  it('the Log work grid says where units come from before anyone types', async () => {
    const grid = await getLogGrid(owner, { date: day });
    const of = (number: string) => grid.rows.find((row) => row.jobNumber === number);
    expect(of(plain.number)?.unitsFrom).toBeNull();
    expect(of(fed.number)?.unitsFrom).toBe(TYPED_UNITS_REFUSED);
    expect(of(billFed.number)?.unitsFrom).toBe(TYPED_UNITS_FROM_WAREHOUSE);
  });
});
