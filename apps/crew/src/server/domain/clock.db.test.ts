/**
 * Phase 3 against the local database (docs/crew/SPEC.md 12 Phase 3 and 13): punches are append only,
 * a client_ref makes retries one punch, a tablet that was offline sends 20 punches and each lands
 * exactly once with its sealed PIN checked, 5 wrong PINs lock a person, the sequence and double taps,
 * the worked examples through the real punch path, time cards rebuilt exactly after any change, the
 * phone clock fence in flag and block, the today board against the punches, and no pay or private
 * field on the kiosk. Runs with the database guard on (the plain role crew_app). Skipped with no database.
 */
import { randomUUID, constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as readers from '@/server/integrations/readers';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { hoursText } from '@/lib/time/round';
import { CALIFORNIA } from '@/lib/time/presets';
import { weekStartOf, zonedToUtc } from '@/lib/time/zone';
import { todayInZone, type DomainContext } from './_shared';
import { createDevice, revokeDevice, savePhoneClockSettings, saveSiteFence } from './kiosk-devices';
import { kioskIdentify, kioskPhoto, kioskPunch, kioskState, PIN_TRIES } from './kiosk-public';
import { saveLaborRules } from './labor-rules';
import { createPerson } from './people';
import { phonePunch } from './phone-clock';
import { hashPin } from './pins';
import { recordPunch } from './punches';
import { setMemberRole } from './roles';
import { ensureSetup } from './settings';
import { readTimeCard } from './time-card-view';
import { computeWeekCard, personWeekBasis, rebuildTimeCards } from './time-cards';
import { readTodayBoard } from './today-board';

/**
 * A person token with a wrong signature. The first character of the signature changes: the last one also holds two
 * bits that are not read, so another last character can still be the same signature.
 */
const withWrongSignature = (token: string): string =>
  token.replace(
    /\.([^.])([^.]*)$/,
    (_all, first: string, rest: string) => `.${first === 'A' ? 'B' : 'A'}${rest}`,
  );

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

describe.skipIf(!ready)('Crew Phase 3: kiosk and clock', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let worker: DomainContext;
  let site: string;
  let token: string;
  let deviceId: string;
  let publicKey: string;
  const crew: string[] = [];
  const today = todayInZone(TZ);
  const lastWeek = addDays(weekStartOf(today, 0), -7);
  const at = (date: string, time: string) => zonedToUtc(date, time, TZ);
  const seal = (pin: string) =>
    publicEncrypt(
      {
        key: createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(pin),
    ).toString('base64');
  const punch = (
    personId: string,
    kind: 'in' | 'out' | 'break_start' | 'break_end' | 'switch',
    when: Date,
    extra: { queued?: boolean; clientRef?: string } = {},
  ) =>
    withOrg(owner.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, owner.orgId, {
          personId,
          siteId: site,
          kind,
          breakKind: kind === 'break_start' ? 'meal' : null,
          at: when,
          source: 'web',
          createdBy: owner.userId,
          ...extra,
        }),
      ),
    );
  const daysOf = (personId: string, weekStart: string) =>
    org.query<{
      work_date: string;
      worked_minutes: number;
      regular_minutes: number;
      ot_minutes: number;
      dt_minutes: number;
      exceptions: string[];
    }>(
      "select to_char(work_date, 'YYYY-MM-DD') as work_date, worked_minutes, regular_minutes, ot_minutes, dt_minutes, exceptions from crew.time_days where org_id = $1 and person_id = $2 and week_start = $3 order by work_date",
      [org.orgId, personId, weekStart],
    );

  beforeAll(async () => {
    org = await createTestOrg('crew-clock');
    owner = await org.member('owner', 'Clock Owner');
    worker = await org.member('member', 'Clock Worker');
    site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    for (let i = 0; i < 8; i += 1)
      crew.push(
        (
          await createPerson(owner, {
            number: String(3000 + i),
            firstName: `Punch${i}`,
            lastName: 'Tester',
            homeSiteId: site,
          })
        ).id,
      );
    await createPerson(owner, {
      number: '3900',
      firstName: 'Wendy',
      lastName: 'Worker',
      homeSiteId: site,
      userId: worker.userId,
    });
    await setMemberRole(owner, { userId: worker.userId, role: 'none' });
    const pin = await hashPin('2468');
    await org.query('update crew.people set pin_hash = $1 where org_id = $2', [pin, org.orgId]);
    const device = await createDevice(owner, {
      siteId: site,
      name: 'Front door',
      identifyMode: 'number_pin',
      photoOnPunch: false,
      defaultLanguage: 'en',
      idleSeconds: 20,
    });
    token = device.token;
    deviceId = device.id;
    publicKey = (await kioskState(token)).device.publicKey;
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
  });

  describe('punches are append only (SPEC 4.6)', () => {
    it('refuses a change and a delete, lets superseded and photo be set once, and lets the purge through', async () => {
      const result = await punch(crew[7]!, 'in', at(lastWeek, '07:00'));
      expect(result.status).toBe('saved');
      const id = result.status === 'saved' ? result.punch.id : '';
      await expect(
        org.query("update crew.punches set punched_at = punched_at + interval '1 minute' where id = $1", [
          id,
        ]),
      ).rejects.toMatchObject({ code: 'KC003' });
      await expect(
        org.query('update crew.punches set kind = $2 where id = $1', [id, 'out']),
      ).rejects.toMatchObject({ code: 'KC003' });
      await expect(org.query('delete from crew.punches where id = $1', [id])).rejects.toMatchObject({
        code: 'KC003',
      });
      await org.query('update crew.punches set superseded_at = now() where id = $1', [id]);
      await expect(
        org.query("update crew.punches set superseded_at = now() + interval '1 day' where id = $1", [id]),
      ).rejects.toMatchObject({ code: 'KC003' });
      await org.query(
        `begin; set local crew.allow_purge = 'on'; delete from crew.punches where id = '${id}'; commit;`,
      );
      expect(await org.query('select 1 from crew.punches where id = $1', [id])).toHaveLength(0);
    });

    it('punch edits are append only too', async () => {
      const made = await punch(crew[7]!, 'in', at(lastWeek, '07:05'));
      const id = made.status === 'saved' ? made.punch.id : '';
      const [edit] = await org.query<{ id: string }>(
        "insert into crew.punch_edits (org_id, person_id, site_id, work_date, week_start, kind, old_punch_id, reason_code, reason, edited_by) values ($1, $2, $3, $4, $5, 'void', $6, 'duplicate', 'Tapped twice', $7) returning id",
        [org.orgId, crew[7], site, lastWeek, lastWeek, id, owner.userId],
      );
      await expect(
        org.query("update crew.punch_edits set reason = 'Something else' where id = $1", [edit!.id]),
      ).rejects.toMatchObject({ code: 'KC004' });
      await expect(org.query('delete from crew.punch_edits where id = $1', [edit!.id])).rejects.toMatchObject(
        { code: 'KC004' },
      );
    });
  });

  describe('the sequence, double taps and retries (SPEC 4.2)', () => {
    it('refuses a tap that breaks the sequence and never stores it', async () => {
      const day = addDays(lastWeek, 1);
      expect((await punch(crew[0]!, 'out', at(day, '06:00'))).status).toBe('refused');
      expect((await punch(crew[0]!, 'in', at(day, '07:00'))).status).toBe('saved');
      const again = await punch(crew[0]!, 'in', at(day, '07:30'));
      expect(again).toMatchObject({ status: 'refused', reason: 'already_in' });
      expect((await punch(crew[0]!, 'break_end', at(day, '08:00'))).status).toBe('refused');
      expect((await punch(crew[0]!, 'out', at(day, '15:00'))).status).toBe('saved');
      expect(await org.query('select 1 from crew.punches where person_id = $1', [crew[0]])).toHaveLength(2);
    });

    it('a forgotten clock out stays "No clock out" and the person can clock in the next day', async () => {
      const day = addDays(lastWeek, 1);
      expect((await punch(crew[5]!, 'in', at(day, '07:00'))).status).toBe('saved');
      const next = await punch(crew[5]!, 'in', at(addDays(day, 1), '07:00'));
      expect(next.status).toBe('saved');
      const days = await daysOf(crew[5]!, lastWeek);
      expect(days.find((row) => row.work_date === day)?.exceptions).toContain('missing_out');
      expect(days.find((row) => row.work_date === addDays(day, 1))?.exceptions ?? []).not.toContain(
        'overlap',
      );
    });

    it('a double tap within 60 seconds is "Already done" and not stored', async () => {
      const day = addDays(lastWeek, 2);
      expect((await punch(crew[0]!, 'in', at(day, '07:00'))).status).toBe('saved');
      expect((await punch(crew[0]!, 'in', new Date(at(day, '07:00').getTime() + 40_000))).status).toBe(
        'already',
      );
    });

    it('a client_ref makes 5 retries one punch', async () => {
      const deviceTime = at(addDays(lastWeek, 3), '07:00').toISOString();
      const results = [];
      for (let i = 0; i < 5; i += 1)
        results.push(
          await kioskPunch(token, {
            clientRef: 'retry-test-0001',
            kind: 'in',
            deviceTime,
            queued: { personId: crew[1]!, via: 'number', pinCipher: seal('2468'), keyVersion: 1 },
          }),
        );
      expect(results.map((result) => result.status)).toEqual([
        'saved',
        'duplicate',
        'duplicate',
        'duplicate',
        'duplicate',
      ]);
      expect(await org.query("select 1 from crew.punches where client_ref = 'retry-test-0001'")).toHaveLength(
        1,
      );
    });
  });

  describe('the kiosk (SPEC 6.2)', () => {
    it('a tablet that was offline sends 20 punches and each lands exactly once, with the sealed PIN checked', async () => {
      const day = addDays(lastWeek, 4);
      const queue = crew.slice(2, 7).flatMap((personId, i) => [
        { personId, kind: 'in' as const, time: `07:0${i}` },
        { personId, kind: 'break_start' as const, time: `11:0${i}` },
        { personId, kind: 'break_end' as const, time: `11:3${i}` },
        { personId, kind: 'out' as const, time: `15:3${i}` },
      ]);
      expect(queue).toHaveLength(20);
      const send = (entry: (typeof queue)[number], index: number) =>
        kioskPunch(token, {
          clientRef: `offline-${index.toString().padStart(4, '0')}`,
          kind: entry.kind,
          breakKind: entry.kind === 'break_start' ? 'meal' : null,
          deviceTime: at(day, entry.time).toISOString(),
          queued: { personId: entry.personId, via: 'number', pinCipher: seal('2468'), keyVersion: 1 },
        });
      // The first try drops half way (the tablet resends everything), then the queue goes again in full.
      for (const [index, entry] of queue.slice(0, 9).entries()) await send(entry, index);
      const second = [];
      for (const [index, entry] of queue.entries()) second.push((await send(entry, index)).status);
      expect(second.filter((status) => status === 'duplicate')).toHaveLength(9);
      expect(second.filter((status) => status === 'saved')).toHaveLength(11);
      const rows = await org.query<{ verified: boolean; queued: boolean }>(
        "select verified, queued from crew.punches where client_ref like 'offline-%'",
      );
      expect(rows).toHaveLength(20);
      expect(rows.every((row) => row.verified && row.queued)).toBe(true);
      for (const personId of crew.slice(2, 7)) {
        const days = await daysOf(personId, lastWeek);
        // Nothing blocks. The day is days old, so the punches also say they came after 3 days offline when that is so.
        const exceptions = days.find((row) => row.work_date === day)?.exceptions ?? ['missing'];
        expect(exceptions.filter((code) => !['long_offline', 'no_shift'].includes(code))).toEqual([]);
      }
    });

    it('a queued punch whose PIN does not open is kept, unverified, and blocks approval', async () => {
      const day = addDays(lastWeek, 5);
      const result = await kioskPunch(token, {
        clientRef: 'bad-pin-0001',
        kind: 'in',
        deviceTime: at(day, '07:00').toISOString(),
        queued: { personId: crew[6]!, via: 'number', pinCipher: seal('1111'), keyVersion: 1 },
      });
      expect(result.status).toBe('saved');
      expect(result.status === 'saved' && result.verified).toBe(false);
      const days = await daysOf(crew[6]!, lastWeek);
      expect(days.find((row) => row.work_date === day)?.exceptions).toEqual(
        expect.arrayContaining(['unverified', 'missing_out']),
      );
    });

    it('a punch photo is kept once for its punch: a JPEG only, and nothing for a punch this clock never sent', async () => {
      const jpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9,
      ]);
      const photoOf = async () =>
        (
          await org.query<{ photo_id: string | null }>(
            'select photo_id from crew.punches where org_id = $1 and client_ref = $2',
            [org.orgId, 'bad-pin-0001'],
          )
        )[0]?.photo_id ?? null;
      expect(await photoOf()).toBeNull();
      await expect(
        kioskPhoto(token, {
          clientRef: 'bad-pin-0001',
          jpegBase64: Buffer.from('not a photo').toString('base64'),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      expect(
        await kioskPhoto(token, { clientRef: 'never-sent-0001', jpegBase64: jpeg.toString('base64') }),
      ).toEqual({ saved: false });
      expect(
        await kioskPhoto(token, { clientRef: 'bad-pin-0001', jpegBase64: jpeg.toString('base64') }),
      ).toEqual({ saved: true });
      const first = await photoOf();
      expect(first).not.toBeNull();
      // Sent again (a retry from the queue): the first photo stays.
      expect(
        await kioskPhoto(token, { clientRef: 'bad-pin-0001', jpegBase64: jpeg.toString('base64') }),
      ).toEqual({ saved: true });
      expect(await photoOf()).toBe(first);
    });

    it('identifies by number and PIN online, and 5 wrong PINs lock the person for 5 minutes', async () => {
      const good = await kioskIdentify(token, { number: '3001', pin: '2468' });
      expect(good.ok).toBe(true);
      let last;
      for (let i = 0; i < PIN_TRIES; i += 1)
        last = await kioskIdentify(token, { number: '3000', pin: '9999' });
      expect(last).toMatchObject({ ok: false, reason: 'locked' });
      expect(await kioskIdentify(token, { number: '3000', pin: '2468' })).toMatchObject({
        ok: false,
        reason: 'locked',
      });
      expect(await kioskIdentify(token, { number: '9999', pin: '2468' })).toMatchObject({
        ok: false,
        reason: 'not_found',
      });
    });

    it('keeps clock time while limiting queued job choices to this site and workspace', async () => {
      const linkedSite = randomUUID();
      const job = randomUUID();
      await org.query('update crew.sites set pulse_site_id=$1 where id=$2', [linkedSite, site]);
      const jobs = vi
        .spyOn(readers, 'readFloorJobs')
        .mockResolvedValue([{ id: job, number: 'J-01', name: 'Assembly' }]);
      try {
        const personId = crew[6]!;
        for (const [time, kind, pulseJobId] of [
          ['07:00', 'in', job],
          ['07:30', 'switch', undefined],
          ['08:00', 'switch', randomUUID()],
          ['08:30', 'switch', job],
          ['09:00', 'switch', null],
          ['09:30', 'out', null],
        ] as const) {
          const result = await kioskPunch(token, {
            clientRef: 'job-tap-' + time,
            kind,
            pulseJobId,
            deviceTime: at(addDays(lastWeek, -2), time).toISOString(),
            queued: { personId, via: 'number', pinCipher: seal('2468'), keyVersion: 1 },
          });
          expect(result.status).toBe('saved');
        }
        expect(jobs).toHaveBeenCalledWith(org.orgId, linkedSite);
        const punches = await org.query(
          "select pulse_job_id from crew.punches where person_id=$1 and client_ref like 'job-tap-%' order by punched_at",
          [personId],
        );
        expect(punches.map((row) => row.pulse_job_id)).toEqual([job, job, null, job, null, null]);
      } finally {
        jobs.mockRestore();
        await org.query('update crew.sites set pulse_site_id=null where id=$1', [site]);
      }
    });

    it('an online punch uses the person token from identify; a forged token is refused', async () => {
      const found = await kioskIdentify(token, { number: '3007', pin: '2468' });
      if (!found.ok) throw new Error('identify failed');
      const result = await kioskPunch(token, {
        clientRef: 'online-0001',
        kind: found.allowed.includes('in') ? 'in' : 'out',
        personToken: found.personToken,
        deviceTime: new Date().toISOString(),
      });
      expect(['saved', 'already']).toContain(result.status);
      await expect(
        kioskPunch(token, {
          clientRef: 'online-0002',
          kind: 'in',
          personToken: withWrongSignature(found.personToken),
        }),
      ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    });

    it('AZ-23: an ended person is refused at the very next punch, inside the 2 minutes their person token lasts', async () => {
      const person = await createPerson(owner, {
        number: '3950',
        firstName: 'Enid',
        lastName: 'Ender',
        homeSiteId: site,
      });
      await org.query('update crew.people set pin_hash = $1 where id = $2', [
        await hashPin('2468'),
        person.id,
      ]);
      const found = await kioskIdentify(token, { number: '3950', pin: '2468' });
      if (!found.ok) throw new Error('identify failed');
      const first = await kioskPunch(token, {
        clientRef: 'ended-0001',
        kind: 'in',
        personToken: found.personToken,
      });
      expect(first.status).toBe('saved');

      await org.query("update crew.people set status = 'ended', end_date = $2 where id = $1", [
        person.id,
        today,
      ]);
      // The same token, seconds later: refused, and nothing is stored.
      await expect(
        kioskPunch(token, { clientRef: 'ended-0002', kind: 'out', personToken: found.personToken }),
      ).rejects.toMatchObject({ code: 'VALIDATION', message: 'That person is not on this tablet.' });
      expect(await kioskIdentify(token, { number: '3950', pin: '2468' })).toMatchObject({
        ok: false,
        reason: 'not_found',
      });

      // A tap saved on the tablet on or before the end date really happened: it is kept.
      const queued = { personId: person.id, via: 'number', pinCipher: seal('2468'), keyVersion: 1 } as const;
      const kept = await kioskPunch(token, {
        clientRef: 'ended-0003',
        kind: 'out',
        deviceTime: new Date().toISOString(),
        queued,
      });
      expect(kept.status).toBe('saved');
      // One timed after the end date did not: refused.
      await org.query('update crew.people set end_date = $2 where id = $1', [person.id, addDays(today, -1)]);
      await expect(
        kioskPunch(token, {
          clientRef: 'ended-0004',
          kind: 'in',
          deviceTime: new Date().toISOString(),
          queued,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      const stored = await org.query<{ client_ref: string }>(
        "select client_ref from crew.punches where person_id = $1 and client_ref like 'ended-%' order by client_ref",
        [person.id],
      );
      expect(stored.map((row) => row.client_ref)).toEqual(['ended-0001', 'ended-0003']);
    });

    it('the roster never carries a pay, private or PIN field, and a revoked link stops at once', async () => {
      const state = await kioskState(token);
      const text = JSON.stringify(state);
      for (const banned of [
        'pinHash',
        'pin_hash',
        'wage',
        'payType',
        'emergency',
        'homeAddress',
        'privateKeyEnc',
        'email',
        'phone',
      ])
        expect(text).not.toContain(banned);
      expect(text).not.toMatch(/\$\d/);
      expect(Object.keys(state.roster[0]!).sort()).toEqual([
        'areaId',
        'badgeHash',
        'breakKind',
        'firstName',
        'hasPin',
        'id',
        'language',
        'name',
        'next',
        'number',
        'since',
        'state',
        'today',
        'usualAreaId',
      ]);
      const spare = await createDevice(owner, {
        siteId: site,
        name: 'Spare',
        identifyMode: 'badge',
        photoOnPunch: false,
        defaultLanguage: 'es',
        idleSeconds: 30,
      });
      expect((await kioskState(spare.token)).device.defaultLanguage).toBe('es');
      await revokeDevice(owner, spare.id);
      await expect(kioskState(spare.token)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(deviceId).toBeTruthy();
    });
  });

  describe('the worked examples through the punch path (SPEC 4.4)', () => {
    it('Federal: Monday to Friday 8.5 hours each is 40.00 regular and 2.50 overtime', async () => {
      const person = (
        await createPerson(owner, { number: '3100', firstName: 'Fed', lastName: 'Example', homeSiteId: site })
      ).id;
      for (let day = 1; day <= 5; day += 1) {
        const date = addDays(lastWeek, day);
        await punch(person, 'in', at(date, '07:00'));
        await punch(person, 'break_start', at(date, '11:00'));
        await punch(person, 'break_end', at(date, '11:30'));
        await punch(person, 'out', at(date, '16:00'));
      }
      const days = await daysOf(person, lastWeek);
      expect(days.map((row) => hoursText(row.regular_minutes))).toEqual([
        '8.50',
        '8.50',
        '8.50',
        '8.50',
        '6.00',
      ]);
      expect(hoursText(days[4]!.ot_minutes)).toBe('2.50');
      const card = await readTimeCard(owner, person, lastWeek);
      expect([hoursText(card.regularMinutes), hoursText(card.otMinutes), hoursText(card.dtMinutes)]).toEqual([
        '40.00',
        '2.50',
        '0.00',
      ]);
    });

    it('California: saving the preset rebuilds the week to 40.00, 12.00 and 1.00', async () => {
      const person = (
        await createPerson(owner, { number: '3101', firstName: 'Cal', lastName: 'Example', homeSiteId: site })
      ).id;
      const plan: readonly [number, string, string][] = [
        [1, '06:00', '16:30'],
        [2, '06:00', '19:30'],
        [3, '07:00', '15:30'],
        [4, '07:00', '15:30'],
        [5, '07:00', '15:30'],
      ];
      for (const [day, start, end] of plan) {
        const date = addDays(lastWeek, day);
        await punch(person, 'in', at(date, start));
        await punch(person, 'break_start', at(date, '11:00'));
        await punch(person, 'break_end', at(date, '11:30'));
        await punch(person, 'out', at(date, end));
      }
      await punch(person, 'in', at(addDays(lastWeek, 6), '07:00'));
      await punch(person, 'out', at(addDays(lastWeek, 6), '13:00'));
      const saved = await saveLaborRules(owner, {
        siteId: site,
        effectiveFrom: lastWeek,
        rules: CALIFORNIA,
        note: 'Test: California',
      });
      expect(saved.rebuilt).toBeGreaterThan(0);
      const card = await readTimeCard(owner, person, lastWeek);
      expect([hoursText(card.regularMinutes), hoursText(card.otMinutes), hoursText(card.dtMinutes)]).toEqual([
        '40.00',
        '12.00',
        '1.00',
      ]);
      const days = await daysOf(person, lastWeek);
      expect(
        days.every((row) => row.regular_minutes + row.ot_minutes + row.dt_minutes === row.worked_minutes),
      ).toBe(true);
    });
  });

  describe('time cards are rebuilt exactly (SPEC 13)', () => {
    it('property: after any sequence of punches and supersedes, the stored card equals a fresh build', async () => {
      const person = (
        await createPerson(owner, { number: '3200', firstName: 'Prop', lastName: 'Erty', homeSiteId: site })
      ).id;
      let seed = 11;
      const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const kinds = ['in', 'break_start', 'break_end', 'switch', 'out'] as const;
      for (let step = 0; step < 40; step += 1) {
        const date = addDays(lastWeek, Math.floor(next() * 7));
        const minute = 300 + Math.floor(next() * 900);
        const when = at(
          date,
          `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
        );
        await punch(person, kinds[Math.floor(next() * kinds.length)]!, when, { queued: next() < 0.5 });
        if (next() < 0.15) {
          await org.query(
            'update crew.punches set superseded_at = now() where id = (select id from crew.punches where person_id = $1 and superseded_at is null order by random() limit 1)',
            [person],
          );
          await withOrg(owner.orgId, () =>
            db.transaction((tx) => rebuildTimeCards(tx, owner.orgId, person, date)),
          );
        }
      }
      const basis = await withOrg(owner.orgId, () => personWeekBasis(db, owner.orgId, person, lastWeek));
      const fresh = await withOrg(owner.orgId, () => computeWeekCard(db, owner.orgId, basis!));
      const stored = await daysOf(person, lastWeek);
      expect(
        stored.map((row) => [
          row.work_date,
          row.worked_minutes,
          row.regular_minutes,
          row.ot_minutes,
          row.dt_minutes,
          [...row.exceptions].sort(),
        ]),
      ).toEqual(
        fresh.card.days.map((day) => [
          day.workDate,
          day.workedMinutes,
          day.regularMinutes,
          day.otMinutes,
          day.dtMinutes,
          [...day.exceptions].sort(),
        ]),
      );
    });
  });

  describe('the phone clock (SPEC 6.3)', () => {
    it('flag keeps a punch outside the fence with the distance; block refuses it; only the distance is stored', async () => {
      await saveSiteFence(owner, { siteId: site, lat: 40.7128, lng: -74.006, radiusM: 150 });
      await savePhoneClockSettings(owner, { phoneClock: true, fenceMode: 'flag' });
      const far = { lat: 40.7306, lng: -73.9352, accuracyM: 20 };
      const flagged = await phonePunch(worker, { kind: 'in', clientRef: 'phone-flag-0001', location: far });
      expect(flagged.status).toBe('saved');
      expect(flagged.status === 'saved' && flagged.outsideFence).toBe(true);
      const [row] = await org.query<{ inside_fence: boolean; fence_distance_m: number }>(
        "select inside_fence, fence_distance_m from crew.punches where client_ref = 'phone-flag-0001'",
      );
      expect(row!.inside_fence).toBe(false);
      expect(row!.fence_distance_m).toBeGreaterThan(5000);
      const columns = await org.query<{ column_name: string }>(
        "select column_name from information_schema.columns where table_schema = 'crew' and table_name = 'punches'",
      );
      expect(
        columns.map((entry) => entry.column_name).filter((name) => /lat|lng|longitude|latitude/.test(name)),
      ).toEqual([]);
      await savePhoneClockSettings(owner, { phoneClock: true, fenceMode: 'block' });
      const blocked = await phonePunch(worker, { kind: 'out', clientRef: 'phone-block-0001', location: far });
      expect(blocked).toMatchObject({ status: 'refused', reason: 'outside_fence' });
      const inside = await phonePunch(worker, {
        kind: 'out',
        clientRef: 'phone-block-0002',
        location: { lat: 40.7129, lng: -74.0061, accuracyM: 10 },
      });
      expect(inside.status).toBe('saved');
      await savePhoneClockSettings(owner, { phoneClock: false, fenceMode: 'flag' });
      expect(
        await phonePunch(worker, { kind: 'in', clientRef: 'phone-off-0001', location: null }),
      ).toMatchObject({ status: 'refused', reason: 'off' });
    });
  });

  describe('the today board (SPEC 6.1)', () => {
    it('matches the punches: who is working, who is on a break', async () => {
      const now = Date.now();
      const a = (
        await createPerson(owner, {
          number: '3300',
          firstName: 'Today',
          lastName: 'Working',
          homeSiteId: site,
        })
      ).id;
      const b = (
        await createPerson(owner, { number: '3301', firstName: 'Today', lastName: 'Break', homeSiteId: site })
      ).id;
      await punch(a, 'in', new Date(now - 60 * 60_000));
      await punch(b, 'in', new Date(now - 90 * 60_000));
      await punch(b, 'break_start', new Date(now - 10 * 60_000));
      const [board] = await readTodayBoard(owner, { siteId: site });
      const here = board!.areas.flatMap((area) => area.here);
      expect(here.find((person) => person.personId === a)?.state).toBe('working');
      expect(here.find((person) => person.personId === b)?.state).toBe('on_break');
      expect(board!.noShift.map((person) => person.personId)).toEqual(expect.arrayContaining([a, b]));
      const open = await org.query<{ person_id: string }>(
        "select person_id from crew.punches p where org_id = $1 and superseded_at is null and punched_at > now() - interval '36 hours' and kind <> 'out' and not exists (select 1 from crew.punches q where q.person_id = p.person_id and q.superseded_at is null and q.kind = 'out' and q.punched_at > p.punched_at) group by person_id",
        [org.orgId],
      );
      expect(here.map((person) => person.personId).sort()).toEqual(
        open
          .map((row) => row.person_id)
          .filter((id) => here.some((person) => person.personId === id))
          .sort(),
      );
      expect(board!.counts.here + board!.counts.onBreak).toBe(here.length);
    });
  });
});
