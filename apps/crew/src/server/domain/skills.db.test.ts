/**
 * Phase 6 against the local database (docs/crew/SPEC.md 4.10, 5.6, 7, 12 Phase 6 and 13): putting the holder of
 * an expired Forklift card on a Receiving shift warns and needs a typed reason (the done criterion), a cleared
 * driver goes on with no warning, a card that ends before the shift says so in the spec sentence, template,
 * shift and skill level requirements are checked; each card is told once when it enters Ending soon and once when
 * it expires, and a renewal quiets the old card; card copies are checked on every read (the supervisor and the
 * person, never a lead); the certifications and skills imports check, commit, re import with nothing changed, and
 * undo; an export imported back changes nothing; a lead sees their crew's cards and no card copies.
 * Runs with the database guard on. Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { expiresFrom, monthDay } from '@/lib/certs';
import { parseCsv } from '@/lib/csv/parse';
import { todayInZone, type DomainContext } from './_shared';
import { sendCertNotices } from './cert-notices';
import {
  addImportRows,
  checkImport,
  commitImport,
  createImportBatch,
  getImportBatch,
  undoImport,
} from './imports';
import { listMyNotices } from './notices';
import { createPerson } from './people';
import { setMemberRole } from './roles';
import { assignPerson, createShift } from './schedule';
import { ensureSetup } from './settings';
import { createArea } from './sites';
import {
  addRequirement,
  readCard,
  removeCard,
  saveCertification,
  saveCertType,
  saveSkill,
  setSkillLevel,
  snoozeEnding,
  uploadCard,
} from './skills';
import { exportCertificationsCsv, readMyCerts, readPersonSkills, readSkillsPage } from './skills-reads';
import { createTemplate } from './templates';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; fields?: Record<string, string> }> {
  try {
    await promise;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message, fields: error.fields };
    throw error;
  }
  throw new Error('expected a refusal');
}

describe.skipIf(!ready)('Crew Phase 6: certifications and skills', { timeout: 180_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supervisor: DomainContext;
  let lead: DomainContext;
  let worker: DomainContext;
  let site: string;
  let receiving: string;
  let forklift: string;
  let kitSkill: string;
  const ids: Record<string, string> = {};
  const today = todayInZone(TZ);
  const nextWeek = addDays(today, 7);
  const notices = (now: Date) =>
    withOrg(owner.orgId, () => db.transaction((tx) => sendCertNotices(tx, owner.orgId, now)));

  beforeAll(async () => {
    org = await createTestOrg('crew-skills');
    owner = await org.member('owner', 'Skill Owner');
    supervisor = await org.member('member', 'Sue Supervisor');
    lead = await org.member('member', 'Lou Lead');
    worker = await org.member('member', 'Wes Worker');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor' });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    receiving = (await createArea(owner, { siteId: site, code: 'RECV', name: 'Receiving' })).id;
    ids.g = (
      await createPerson(owner, {
        number: '6001',
        firstName: 'Gus',
        lastName: 'Lead',
        homeSiteId: site,
        userId: lead.userId,
      })
    ).id;
    ids.x = (
      await createPerson(owner, {
        number: '6002',
        firstName: 'Xan',
        lastName: 'Expired',
        homeSiteId: site,
        leadPersonId: ids.g,
      })
    ).id;
    ids.c = (
      await createPerson(owner, { number: '6003', firstName: 'Cleo', lastName: 'Cleared', homeSiteId: site })
    ).id;
    ids.e = (
      await createPerson(owner, { number: '6004', firstName: 'Eli', lastName: 'Ending', homeSiteId: site })
    ).id;
    ids.w = (
      await createPerson(owner, {
        number: '6005',
        firstName: 'Wes',
        lastName: 'Worker',
        homeSiteId: site,
        userId: worker.userId,
      })
    ).id;
    forklift = (
      await saveCertType(owner, {
        code: 'forklift',
        name: 'Forklift',
        validMonths: 36,
        warnDays: 30,
        cardRequired: true,
      })
    ).id;
    kitSkill = (await saveSkill(supervisor, { kind: 'kit', name: 'Kit A100' })).id;
    await addRequirement(supervisor, { targetType: 'area', targetId: receiving, certTypeId: forklift });
    // Xan's card ended 12 days ago; Cleo's is good for years; Eli's ends in 9 days.
    ids.xCard = (
      await saveCertification(supervisor, {
        personId: ids.x,
        typeId: forklift,
        earnedOn: '2020-01-01',
        expiresOn: addDays(today, -12),
      })
    ).id;
    ids.cCard = (
      await saveCertification(supervisor, {
        personId: ids.c,
        typeId: forklift,
        earnedOn: addDays(today, -60),
      })
    ).id;
    ids.eCard = (
      await saveCertification(supervisor, {
        personId: ids.e,
        typeId: forklift,
        earnedOn: '2021-01-01',
        expiresOn: addDays(today, 9),
      })
    ).id;
  }, 240_000);

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  it('works out the end of a card from the months its type is good for', async () => {
    const card = (await readPersonSkills(owner, ids.c!)).certs[0]!;
    expect(card.expiresOn).toBe(expiresFrom(addDays(today, -60), 36));
    expect(card.status).toBe('good');
  });

  it('assigning the expired card holder to Receiving warns and needs a reason; a cleared driver goes on with no warning', async () => {
    const shift = await createShift(supervisor, {
      siteId: site,
      workDate: nextWeek,
      startTime: '06:00',
      endTime: '14:30',
      unpaidBreakMinutes: 30,
      headcount: 3,
      areaId: receiving,
    });
    const refused = await refusal(assignPerson(supervisor, { shiftId: shift.id, personId: ids.x! }));
    expect(refused.code).toBe('VALIDATION');
    expect(refused.message).toContain(
      `Forklift card ended ${monthDay(addDays(today, -12))}. It has expired.`,
    );
    expect(refused.fields?.overrideReason).toBeTruthy();
    const made = await assignPerson(supervisor, {
      shiftId: shift.id,
      personId: ids.x!,
      overrideReason: 'Works next to a cleared driver',
    });
    expect(made.warnings.map((warning) => warning.kind)).toEqual(['not_cleared']);
    const stored = await org.query<{ override_reason: string; warnings: { kind: string }[] }>(
      'select override_reason, warnings from crew.shift_assignments where org_id = $1 and id = $2',
      [org.orgId, made.id],
    );
    expect(stored[0]?.override_reason).toBe('Works next to a cleared driver');
    expect(stored[0]?.warnings[0]?.kind).toBe('not_cleared');
    expect((await assignPerson(supervisor, { shiftId: shift.id, personId: ids.c! })).warnings).toEqual([]);
  });

  it('says a card ends before the shift, in the spec sentence', async () => {
    const later = addDays(today, 20);
    const shift = await createShift(supervisor, {
      siteId: site,
      workDate: later,
      startTime: '06:00',
      endTime: '14:30',
      unpaidBreakMinutes: 30,
      headcount: 1,
      areaId: receiving,
    });
    const refused = await refusal(assignPerson(supervisor, { shiftId: shift.id, personId: ids.e! }));
    expect(refused.message).toContain(
      `Forklift card ends ${monthDay(addDays(today, 9))}, before this shift on ${monthDay(later)}.`,
    );
  });

  it('checks template, shift and skill level requirements', async () => {
    const template = await createTemplate(supervisor, {
      siteId: site,
      code: 'KITX',
      name: 'Kit run',
      startTime: '15:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      weekdays: [1],
    });
    await addRequirement(supervisor, {
      targetType: 'shift_template',
      targetId: template.id,
      skillId: kitSkill,
      minLevel: 2,
    });
    await setSkillLevel(supervisor, { personId: ids.c!, skillId: kitSkill, level: 1 });
    const shift = await createShift(supervisor, {
      siteId: site,
      workDate: addDays(today, 30),
      templateId: template.id,
      headcount: 2,
    });
    const refused = await refusal(assignPerson(supervisor, { shiftId: shift.id, personId: ids.c! }));
    expect(refused.message).toContain('Kit A100 is at Can do it. This shift needs Skilled.');
    await setSkillLevel(supervisor, { personId: ids.c!, skillId: kitSkill, level: 2 });
    expect((await assignPerson(supervisor, { shiftId: shift.id, personId: ids.c! })).warnings).toEqual([]);
    // A requirement on just this shift.
    await addRequirement(supervisor, { targetType: 'shift', targetId: shift.id, certTypeId: forklift });
    const missing = await refusal(assignPerson(supervisor, { shiftId: shift.id, personId: ids.w! }));
    expect(missing.message).toContain('No Forklift card on file.');
    expect(missing.message).toContain('Not trained on Kit A100 yet. This shift needs Skilled.');
  });

  it('tells each card once when it enters Ending soon and once when it expires, to the supervisor', async () => {
    const first = await notices(new Date());
    // Xan's card is already over (the expired notice only); Eli's ends in 9 days (the soon notice).
    expect(first).toMatchObject({ soon: 1, expired: 1 });
    const mine = await listMyNotices(supervisor);
    expect(mine.items.map((item) => item.title).sort()).toEqual([
      "Eli Ending's Forklift card ends soon",
      "Xan Expired's Forklift card has expired",
    ]);
    expect(await notices(new Date())).toMatchObject({ soon: 0, expired: 0, notices: 0 });
    // Ten days later Eli's card is over: the expired notice, once.
    const later = new Date(Date.now() + 10 * 86_400_000);
    expect(await notices(later)).toMatchObject({ soon: 0, expired: 1 });
    expect(await notices(later)).toMatchObject({ notices: 0 });
  });

  it('a renewed card quiets the old one, and changing a card end asks again', async () => {
    await saveCertification(supervisor, { personId: ids.x!, typeId: forklift, earnedOn: today });
    const status = (await readPersonSkills(supervisor, ids.x!)).certs.map((card) => card.status).sort();
    expect(status).toEqual(['expired', 'good']);
    const page = await readSkillsPage(supervisor);
    expect(page.rows.find((row) => row.personId === ids.x)?.certs[forklift]?.status).toBe('good');
    await org.query(
      'update crew.person_certifications set expires_on = $3, warned_soon_at = null, warned_expired_at = null where org_id = $1 and id = $2',
      [org.orgId, ids.xCard, addDays(today, -1)],
    );
    expect(await notices(new Date())).toMatchObject({ notices: 0 });
  });

  it('Ending soon lists cards in the next 60 days, and "tell me again in a week" hides one for this reader', async () => {
    const before = await readSkillsPage(supervisor);
    expect(before.ending.map((entry) => entry.personId)).toContain(ids.e);
    await snoozeEnding(supervisor, [ids.eCard!]);
    const after = await readSkillsPage(supervisor);
    expect(after.ending.map((entry) => entry.personId)).not.toContain(ids.e);
    expect(after.snoozed).toBeGreaterThan(0);
    expect((await readSkillsPage(owner)).ending.map((entry) => entry.personId)).toContain(ids.e);
  });

  it('card copies: only a real image or PDF, read by the supervisor and the person, never a lead', async () => {
    expect(
      (
        await refusal(
          uploadCard(supervisor, {
            certId: ids.cCard!,
            name: 'card.png',
            contentType: 'image/png',
            bytes: new TextEncoder().encode('not an image'),
          }),
        )
      ).code,
    ).toBe('VALIDATION');
    const wesCard = await saveCertification(supervisor, {
      personId: ids.w!,
      typeId: forklift,
      earnedOn: today,
    });
    const file = await uploadCard(supervisor, {
      certId: wesCard.id,
      name: 'wes.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    expect(file.url).toBe(`/api/v1/files/${file.id}`);
    expect((await readCard(supervisor, file.id)).bytes.byteLength).toBe(PNG.byteLength);
    expect((await readCard(worker, file.id)).contentType).toBe('image/png');
    expect((await refusal(readCard(lead, file.id))).code).toBe('NOT_FOUND');
    const mine = await readMyCerts(worker);
    expect(mine.certs[0]?.cardUrl).toBe(file.url);
    expect(mine.certs[0]?.cardName).toBe('wes.png');
    expect((await readCard(supervisor, file.id)).name).toBe('wes.png');

    // A new copy replaces the old one: the old file is gone for good.
    const pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    const next = await uploadCard(supervisor, {
      certId: wesCard.id,
      name: 'wes card.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });
    expect(next).toMatchObject({
      name: 'wes card.pdf',
      contentType: 'application/pdf',
      sizeBytes: pdf.byteLength,
    });
    expect((await refusal(readCard(supervisor, file.id))).code).toBe('NOT_FOUND');
    const read = await readCard(worker, next.id);
    expect(read.contentType).toBe('application/pdf');
    expect(Buffer.from(read.bytes).equals(Buffer.from(pdf))).toBe(true);
    expect((await readMyCerts(worker)).certs[0]).toMatchObject({
      cardUrl: next.url,
      cardName: 'wes card.pdf',
    });

    // Taking the copy off leaves the card and no file.
    expect(await removeCard(supervisor, wesCard.id)).toEqual({ removed: true });
    expect((await refusal(readCard(supervisor, next.id))).code).toBe('NOT_FOUND');
    expect((await readMyCerts(worker)).certs[0]).toMatchObject({ cardUrl: null, cardName: null });
    const again = await uploadCard(supervisor, {
      certId: wesCard.id,
      name: 'wes.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    expect((await readMyCerts(worker)).certs[0]?.cardUrl).toBe(again.url);
  });

  it('a lead sees their crew and the card status, never a card copy', async () => {
    const page = await readSkillsPage(lead);
    expect(page.rows.map((row) => row.personId)).toEqual([ids.x]);
    expect(Object.values(page.rows[0]!.certs).every((cell) => cell.cardUrl === null)).toBe(true);
    expect(page.can.manage).toBe(false);
    expect((await refusal(setSkillLevel(lead, { personId: ids.x!, skillId: kitSkill, level: 1 }))).code).toBe(
      'FORBIDDEN',
    );
  });

  it('imports a certifications file, brings it in again with nothing changed, and undoes it', async () => {
    const headers = ['employee_number', 'certification_code', 'earned_on', 'expires_on'];
    const cells = [
      ['6004', 'FORKLIFT', '2026-01-15', ''],
      ['6005', 'forklift', '2025-06-01', '2028-05-31'],
      ['9999', 'FORKLIFT', '', ''],
      ['6003', 'CRANE', '', ''],
    ];
    const batch = await createImportBatch(supervisor, {
      stream: 'certifications',
      fileName: 'certs.csv',
      fileSize: 100,
      headers,
      columns: headers,
    });
    await addImportRows(
      supervisor,
      batch.id,
      cells.map((row, index) => ({ rowNumber: index + 2, cells: row })),
    );
    const summary = await checkImport(supervisor, batch.id, { mode: 'skip' });
    expect(summary).toMatchObject({ create: 2, error: 2 });
    const detail = await getImportBatch(supervisor, batch.id);
    expect(detail.rows[2]?.messages[0]?.message).toBe('There is no person with the number 9999.');
    expect(detail.rows[3]?.messages[0]?.message).toContain('There is no certification with the code CRANE.');
    expect(detail.rows[0]?.personId).toBe(ids.e);
    await commitImport(supervisor, batch.id);
    const eli = (await readPersonSkills(supervisor, ids.e!)).certs.find(
      (card) => card.earnedOn === '2026-01-15',
    );
    expect(eli?.expiresOn).toBe('2029-01-14');
    const again = await createImportBatch(supervisor, {
      stream: 'certifications',
      fileName: 'certs.csv',
      fileSize: 100,
      headers,
      columns: headers,
    });
    await addImportRows(
      supervisor,
      again.id,
      cells.slice(0, 2).map((row, index) => ({ rowNumber: index + 2, cells: row })),
    );
    expect(await checkImport(supervisor, again.id)).toMatchObject({ create: 0, unchanged: 2 });
    expect(await undoImport(supervisor, batch.id)).toEqual({ removed: 2, restored: 0 });
    expect(
      (await readPersonSkills(supervisor, ids.e!)).certs.some((card) => card.earnedOn === '2026-01-15'),
    ).toBe(false);
  });

  it('imports a skills file with a new skill and level words, and undo puts levels back and takes the new skill away', async () => {
    const headers = ['employee_number', 'skill_kind', 'skill_name', 'level'];
    const batch = await createImportBatch(supervisor, {
      stream: 'skills',
      fileName: 'skills.csv',
      fileSize: 80,
      headers,
      columns: headers,
    });
    await addImportRows(supervisor, batch.id, [
      { rowNumber: 2, cells: ['6003', 'kit', 'Kit A100', 'Can train others'] },
      { rowNumber: 3, cells: ['6004', 'line', 'Line 9', '1'] },
    ]);
    expect(await checkImport(supervisor, batch.id)).toMatchObject({ create: 1, update: 1, error: 0 });
    await commitImport(supervisor, batch.id);
    const cleo = await readPersonSkills(supervisor, ids.c!);
    expect(cleo.skills.find((skill) => skill.skillId === kitSkill)?.level).toBe(3);
    expect((await readPersonSkills(supervisor, ids.e!)).skills.map((skill) => skill.name)).toEqual([
      'Line 9',
    ]);
    expect(await undoImport(supervisor, batch.id)).toEqual({ removed: 1, restored: 1 });
    expect(
      (await readPersonSkills(supervisor, ids.c!)).skills.find((skill) => skill.skillId === kitSkill)?.level,
    ).toBe(2);
    expect((await readSkillsPage(supervisor)).skills.map((skill) => skill.name)).not.toContain('Line 9');
  });

  it('an exported certifications file imports back with nothing changed', async () => {
    const file = await exportCertificationsCsv(owner);
    const parsed = parseCsv(file.csv);
    expect(parsed.headers).toEqual([
      'employee_number',
      'certification_code',
      'earned_on',
      'expires_on',
      'note',
    ]);
    const batch = await createImportBatch(owner, {
      stream: 'certifications',
      fileName: file.fileName,
      fileSize: file.csv.length,
      headers: parsed.headers,
      columns: parsed.headers,
    });
    await addImportRows(
      owner,
      batch.id,
      parsed.rows.map((cells, index) => ({ rowNumber: index + 2, cells })),
    );
    const summary = await checkImport(owner, batch.id);
    expect(summary.create + summary.update + summary.error).toBe(0);
    expect(summary.unchanged).toBe(parsed.rows.length);
  });
});
