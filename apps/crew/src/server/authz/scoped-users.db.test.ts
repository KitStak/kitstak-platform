/**
 * CFG-10 (CONFIGURATION_MATRIX.md sections 4.2 and 4.3): the Crew scoped user S-4 (a supervisor tied
 * to one site and a person or punch of another site) and the Crew part of N-1 (another workspace's
 * record ids). Runs against the local database with the guard on; each run makes its own throwaway
 * workspaces and removes them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { createPerson, getPerson, listPeople, removePerson, updatePerson } from '@/server/domain/people';
import { findPeople } from '@/server/domain/people-search';
import { editPunch } from '@/server/domain/punch-edits';
import { setMemberRole } from '@/server/domain/roles';
import { ensureSetup } from '@/server/domain/settings';
import { createSite } from '@/server/domain/sites';
import { readTimeCard } from '@/server/domain/time-card-view';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const WORK_DATE = '2026-03-02';

describe.skipIf(!ready)('Crew scoped users and other workspaces', { timeout: 30_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let mainSup: DomainContext;
  let everySiteSup: DomainContext;
  let stranger: DomainContext;
  let mainSite: string;
  let ks2Site: string;
  let mainPerson: string;
  let ks2Person: string;
  let ks2Punch: string;

  const personRow = async (id: string) =>
    (
      await org.query<{ first_name: string; deleted_at: Date | null; version: number }>(
        'select first_name, deleted_at, version from crew.people where id = $1',
        [id],
      )
    )[0]!;
  const punchCount = async (personId: string) =>
    (
      await org.query<{ n: number }>(
        'select count(*)::int as n from crew.punches where org_id = $1 and person_id = $2',
        [org.orgId, personId],
      )
    )[0]!.n;

  beforeAll(async () => {
    org = await createTestOrg('crew-scoped');
    other = await createTestOrg('crew-scoped-other');
    owner = await org.member('owner', 'Scoped Owner');
    mainSup = await org.member('member', 'Scoped Main Supervisor');
    everySiteSup = await org.member('member', 'Scoped Every Site Supervisor');
    stranger = await other.member('owner', 'Other Workspace Owner');
    mainSite = (await ensureSetup(owner.orgId, { timezone: 'America/Chicago' })).defaultSite.id;
    ks2Site = (
      await createSite(owner, { code: 'KS2', name: 'KS2', timezone: 'America/Chicago', weekStart: 0 })
    ).id;
    await ensureSetup(stranger.orgId, { timezone: 'America/Chicago' });
    await setMemberRole(owner, { userId: mainSup.userId, role: 'supervisor', siteIds: [mainSite] });
    await setMemberRole(owner, { userId: everySiteSup.userId, role: 'supervisor' });
    mainPerson = (
      await createPerson(owner, { number: 'M1', firstName: 'Mara', lastName: 'Main', homeSiteId: mainSite })
    ).id;
    ks2Person = (
      await createPerson(owner, { number: 'K1', firstName: 'Kiran', lastName: 'Kansas', homeSiteId: ks2Site })
    ).id;
    ks2Punch = (
      await editPunch(owner, {
        personId: ks2Person,
        workDate: WORK_DATE,
        action: 'add',
        kind: 'in',
        time: '09:00',
        reasonCode: 'forgot_in',
        reason: 'Forgot to clock in',
      })
    ).newPunchId!;
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  describe('S-4: a supervisor tied to the main site and a KS2 person or punch', () => {
    it('reads the KS2 person as missing and keeps reading the main site person', async () => {
      await expect(getPerson(mainSup, ks2Person)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect((await getPerson(mainSup, mainPerson)).person.firstName).toBe('Mara');
    });

    it('lists and finds only the people of the main site', async () => {
      const listed = (await listPeople(mainSup, { status: 'all' })).items.map((item) => item.id);
      expect(listed).toContain(mainPerson);
      expect(listed).not.toContain(ks2Person);
      expect(await findPeople(mainSup, 'Kiran')).toEqual([]);
      expect((await findPeople(mainSup, 'Mara')).map((hit) => hit.id)).toEqual([mainPerson]);
    });

    it('cannot change or remove the KS2 person: missing, and nothing is written', async () => {
      const before = await personRow(ks2Person);
      await expect(
        updatePerson(mainSup, ks2Person, before.version, {
          firstName: 'Changed',
          lastName: 'Kansas',
          homeSiteId: ks2Site,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(removePerson(mainSup, ks2Person)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await personRow(ks2Person)).toEqual(before);
    });

    it('is refused the KS2 time card', async () => {
      // Refused either way. Which of the two codes is answered is not pinned here: section 4.2
      // expects "404 or hidden" (see the note under the coverage table in CONFIGURATION_MATRIX.md).
      const refusal = { code: expect.stringMatching(/^(NOT_FOUND|FORBIDDEN)$/) };
      await expect(readTimeCard(mainSup, ks2Person, WORK_DATE)).rejects.toMatchObject(refusal);
    });

    it('cannot fix, add or void a KS2 punch, and nothing is written', async () => {
      const before = await punchCount(ks2Person);
      const refusal = { code: expect.stringMatching(/^(NOT_FOUND|FORBIDDEN)$/) };
      const fix = {
        personId: ks2Person,
        workDate: WORK_DATE,
        reasonCode: 'forgot_in',
        reason: 'Not mine',
      } as const;
      await expect(editPunch(mainSup, { ...fix, action: 'void', punchId: ks2Punch })).rejects.toMatchObject(
        refusal,
      );
      await expect(
        editPunch(mainSup, { ...fix, action: 'add', kind: 'out', time: '17:00' }),
      ).rejects.toMatchObject(refusal);
      expect(await punchCount(ks2Person)).toBe(before);
      const superseded = await org.query<{ superseded_at: Date | null }>(
        'select superseded_at from crew.punches where id = $1',
        [ks2Punch],
      );
      expect(superseded[0]?.superseded_at).toBeNull();
    });

    it('a supervisor with no site list reads both sites', async () => {
      const listed = (await listPeople(everySiteSup, { status: 'all' })).items.map((item) => item.id);
      expect(listed).toEqual(expect.arrayContaining([mainPerson, ks2Person]));
      expect((await getPerson(everySiteSup, ks2Person)).person.firstName).toBe('Kiran');
    });
  });

  describe("N-1: another workspace's person and punch ids", () => {
    it('reads them as missing', async () => {
      await expect(getPerson(stranger, ks2Person)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(readTimeCard(stranger, ks2Person, WORK_DATE)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await findPeople(stranger, 'Kiran')).toEqual([]);
      expect((await listPeople(stranger, { status: 'all' })).items).toEqual([]);
    });

    it('updates, removes and punch fixes answer missing, and nothing is written', async () => {
      const before = await personRow(ks2Person);
      const punches = await punchCount(ks2Person);
      await expect(
        updatePerson(stranger, ks2Person, before.version, {
          firstName: 'Taken',
          lastName: 'Kansas',
          homeSiteId: ks2Site,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(removePerson(stranger, ks2Person)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        editPunch(stranger, {
          personId: ks2Person,
          workDate: WORK_DATE,
          action: 'void',
          punchId: ks2Punch,
          reasonCode: 'forgot_in',
          reason: 'Not mine',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await personRow(ks2Person)).toEqual(before);
      expect(await punchCount(ks2Person)).toBe(punches);
    });

    it("cannot put a new person on another workspace's site (a link field)", async () => {
      await expect(
        createPerson(stranger, { number: 'X1', firstName: 'Cross', lastName: 'Org', homeSiteId: ks2Site }),
      ).rejects.toMatchObject({ code: 'VALIDATION' });
      const rows = await org.query('select id from crew.people where number = $1 and home_site_id = $2', [
        'X1',
        ks2Site,
      ]);
      expect(rows).toEqual([]);
    });
  });
});
