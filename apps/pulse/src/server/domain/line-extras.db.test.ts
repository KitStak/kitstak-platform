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
import { planDayLines } from '@/features/jobs/work-days';
import { parseCsv } from '@/lib/csv/parse';
import { appendImportRows, checkImportBatch, createImportBatch, listImportRows } from './imports';
import { createLaborClass } from './labor';
import {
  createClient,
  createJob,
  getLogGrid,
  listProduction,
  saveProductionDay,
  saveProductionEntry,
} from './test-exports';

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

  it('a day save that only moves saved Scrap and Rework to the first line still saves; a real raise is refused', async () => {
    // The day form sends Scrap and Rework as day totals on the first line (planDayLines). A fed day
    // whose saved Scrap sits on the second line must still take an hours or note change.
    const packer = (await createLaborClass(owner, { code: 'XPACK', name: 'Packer extras' })).id;
    const lead = (await createLaborClass(owner, { code: 'XLEAD', name: 'Lead extras' })).id;
    const job = await createJob(owner, {
      name: 'Returns program day',
      clientId: (await createClient(owner, { name: 'Day Extras Co' })).id,
      status: 'active',
      kind: 'ongoing',
      unitPrice: '1.0000',
      startDate: day,
    });
    // Logged before the program fed the job: Scrap 3 and Rework 1 on the second line only.
    const first = await saveProductionDay(owner, {
      jobId: job.id,
      workDate: day,
      mode: 'create',
      lines: [
        { laborClassId: packer, headcount: '2', hours: '8' },
        { laborClassId: lead, unitsScrap: '3', unitsRework: '1', headcount: '1', hours: '4' },
      ],
    });
    await mirrorBuild(job.id);
    const rows = [packer, lead].map((id) => first.entries.find((row) => row.laborClassId === id)!);
    const save = (unitsScrap: string, note: string) =>
      saveProductionDay(owner, {
        jobId: job.id,
        workDate: day,
        mode: 'edit',
        read: first.entries.map((row) => ({ id: row.id, version: row.version })),
        lines: planDayLines({
          unitsGood: '0',
          unitsScrap,
          unitsRework: '1',
          note,
          lines: rows.map((row) => ({
            id: row.id,
            laborClassId: row.laborClassId,
            shift: row.shift,
            headcount: row.headcount,
            hours: row.id === rows[1]!.id ? '5' : row.hours,
            setupHours: '0',
            overtimeHours: '0',
          })),
        }),
      });
    // A raise of the day total (3 to 4) is refused, with nothing written.
    await expect(save('4', 'More scrap')).rejects.toThrow(lineExtrasRefusal(['unitsScrap']));
    // Same totals, moved to the first line, plus an hours and a note change: saved.
    const saved = await save('3', 'Lead stayed an hour');
    const byClass = (id: string) => saved.entries.find((row) => row.laborClassId === id)!;
    expect(Number(byClass(packer).unitsScrap)).toBe(3);
    expect(Number(byClass(packer).unitsRework)).toBe(1);
    expect(Number(byClass(lead).unitsScrap)).toBe(0);
    expect(Number(byClass(lead).hours)).toBe(5);
  });

  /** A fed day with Packer (no extras) and Lead (Scrap 3, Rework 1), as read for an edit. */
  const fedDay = async (name: string) => {
    const packer = (await createLaborClass(owner, { code: `P${name}`, name: `Packer ${name}` })).id;
    const lead = (await createLaborClass(owner, { code: `L${name}`, name: `Lead ${name}` })).id;
    const job = await createJob(owner, {
      name: `Program day ${name}`,
      clientId: (await createClient(owner, { name: `Day Co ${name}` })).id,
      status: 'active',
      kind: 'ongoing',
      unitPrice: '1.0000',
      startDate: day,
    });
    const first = await saveProductionDay(owner, {
      jobId: job.id,
      workDate: day,
      mode: 'create',
      lines: [
        { laborClassId: packer, headcount: '2', hours: '8' },
        { laborClassId: lead, unitsScrap: '3', unitsRework: '1', headcount: '1', hours: '4' },
      ],
    });
    await mirrorBuild(job.id);
    const row = (id: string) => first.entries.find((entry) => entry.laborClassId === id)!;
    return {
      job,
      first,
      packer: row(packer),
      lead: row(lead),
      read: first.entries.map((entry) => ({ id: entry.id, version: entry.version })),
    };
  };
  const totals = (entries: readonly { unitsScrap: string; unitsRework: string }[]) => ({
    scrap: entries.reduce((sum, entry) => sum + Number(entry.unitsScrap), 0),
    rework: entries.reduce((sum, entry) => sum + Number(entry.unitsRework), 0),
  });

  it('counts a line that leaves Scrap or Rework out at its saved value, so the API cannot raise the day', async () => {
    const d = await fedDay('OMIT');
    // The totals sent on Packer, nothing on Lead: Lead keeps 3 and 1, so the day would hold 6 and 2.
    const line = (row: typeof d.packer) => ({
      id: row.id,
      laborClassId: row.laborClassId,
      shift: row.shift,
      headcount: row.headcount,
      hours: row.hours,
    });
    await expect(
      saveProductionDay(owner, {
        jobId: d.job.id,
        workDate: day,
        mode: 'edit',
        read: d.read,
        lines: [{ ...line(d.packer), unitsScrap: '3', unitsRework: '1' }, line(d.lead)],
      }),
    ).rejects.toThrow(lineExtrasRefusal(['unitsScrap', 'unitsRework']));
    // Leaving the fields off every line keeps the day as it was: an hours change saves.
    const saved = await saveProductionDay(owner, {
      jobId: d.job.id,
      workDate: day,
      mode: 'edit',
      read: d.read,
      lines: [line(d.packer), { ...line(d.lead), hours: '6' }],
    });
    expect(totals(saved.entries)).toEqual({ scrap: 3, rework: 1 });
  });

  it("lets the day form take off the line that holds the day's Scrap and Rework", async () => {
    const d = await fedDay('DROP');
    // The form puts the day's Scrap and Rework on the line that stays.
    const saved = await saveProductionDay(owner, {
      jobId: d.job.id,
      workDate: day,
      mode: 'edit',
      read: d.read,
      lines: planDayLines({
        unitsGood: '0',
        unitsScrap: '3',
        unitsRework: '1',
        note: null,
        lines: [
          {
            id: d.packer.id,
            laborClassId: d.packer.laborClassId,
            shift: d.packer.shift,
            headcount: d.packer.headcount,
            hours: d.packer.hours,
            setupHours: '0',
            overtimeHours: '0',
          },
        ],
      }),
    });
    expect(saved.entries.map((entry) => entry.id)).toEqual([d.packer.id]);
    expect(totals(saved.entries)).toEqual({ scrap: 3, rework: 1 });
  });

  it('refuses Overtime on a fed job in a production import; other jobs take it', async () => {
    const csv = [
      'work_date,job_number,units_good,people,labor_hours,overtime_hours',
      `${day},${fed.number},0,2,8,3`,
      `${day},${plain.number},0,2,8,3`,
    ].join('\n');
    const parsed = parseCsv(csv);
    const start = await createImportBatch(owner, {
      stream: 'production',
      fileName: 'production.csv',
      fileSize: csv.length,
      headers: parsed.headers,
      delimiter: parsed.delimiter,
    });
    await appendImportRows(
      owner,
      start.batch.id,
      parsed.rows.map((cells, index) => ({ n: parsed.rowNumbers[index] as number, cells })),
      { done: true },
    );
    const checked = await checkImportBatch(owner, start.batch.id, { options: {} });
    expect(checked.problems).toEqual([]);
    // The plain job already has a line that day, so its row updates it.
    expect(checked.counts).toMatchObject({ error: 1, update: 1 });
    const problems = await listImportRows(owner, checked.id, { action: 'error' });
    expect(problems.rows).toHaveLength(1);
    expect(problems.rows[0]?.messages[0]).toMatchObject({
      level: 'error',
      column: 'overtime_hours',
      text: lineExtrasRefusal(['overtimeHours']),
    });
  });
});
