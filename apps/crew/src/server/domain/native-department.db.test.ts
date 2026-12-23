import { ensureSetup } from './settings';
import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { createPerson, updatePerson, getPerson } from './people';
import { setMemberRole } from './roles';
it.skipIf(!(await databaseReady()))('keeps a department through an unrelated person edit', async () => {
  const org = await createTestOrg('native-dept');
  try {
    const owner = await org.member('owner', 'Owner');
    await ensureSetup(owner.orgId, { timezone: 'America/New_York' });
    await org.query(
      "insert into core.catalog_entries(org_id,kind,code,name) values($1,'department','QA','Quality')",
      [org.orgId],
    );
    const form = { firstName: 'Dana', lastName: 'Tester' };
    const made = await createPerson(owner, { ...form, departmentCode: 'QA' });
    const { person } = await getPerson(owner, made.id);
    expect(person.departmentCode).toBe('QA');
    await updatePerson(owner, made.id, person.version, { ...form, lastName: 'Demo' });
    expect((await getPerson(owner, made.id)).person.departmentCode).toBe('QA');
  } finally {
    await org.destroy();
  }
});

it.skipIf(!(await databaseReady()))(
  'F-150: logs each department change with the old and new code, for a person manager only',
  async () => {
    const org = await createTestOrg('native-dept-log');
    try {
      const owner = await org.member('owner', 'Owner');
      await ensureSetup(owner.orgId, { timezone: 'America/New_York' });
      await org.query(
        "insert into core.catalog_entries(org_id,kind,code,name) values($1,'department','QA','Quality'),($1,'department','OPS','Operations')",
        [org.orgId],
      );
      const form = { firstName: 'Dana', lastName: 'Tester' };
      const made = await createPerson(owner, { ...form, departmentCode: 'QA' });
      const changes = async () =>
        (await getPerson(owner, made.id)).activity
          .filter((entry) => entry.verb === 'person.department_changed')
          .map((entry) => [entry.before?.departmentCode ?? null, entry.after?.departmentCode ?? null])
          .reverse();
      expect(await changes()).toEqual([[null, 'QA']]);

      // An edit that leaves the department alone, or sends the same code, logs nothing more.
      let { person } = await getPerson(owner, made.id);
      await updatePerson(owner, made.id, person.version, { ...form, lastName: 'Demo' });
      ({ person } = await getPerson(owner, made.id));
      await updatePerson(owner, made.id, person.version, {
        ...form,
        departmentCode: 'QA',
        previousDepartmentCode: 'QA',
      });
      expect(await changes()).toEqual([[null, 'QA']]);

      ({ person } = await getPerson(owner, made.id));
      await updatePerson(owner, made.id, person.version, {
        ...form,
        departmentCode: 'OPS',
        previousDepartmentCode: 'QA',
      });
      ({ person } = await getPerson(owner, made.id));
      await updatePerson(owner, made.id, person.version, {
        ...form,
        departmentCode: null,
        previousDepartmentCode: 'OPS',
      });
      expect(await changes()).toEqual([
        [null, 'QA'],
        ['QA', 'OPS'],
        ['OPS', null],
      ]);
      const rows = await org.query<{ actor_id: string; entity_id: string }>(
        "select actor_id, entity_id from crew.activity where org_id=$1 and verb='person.department_changed'",
        [org.orgId],
      );
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.actor_id === owner.userId && row.entity_id === made.id)).toBe(true);

      // A refused change (a stale previous code) logs nothing.
      ({ person } = await getPerson(owner, made.id));
      await expect(
        updatePerson(owner, made.id, person.version, {
          ...form,
          departmentCode: 'QA',
          previousDepartmentCode: 'OPS',
        }),
      ).rejects.toThrow('Check the department code');
      expect(await changes()).toHaveLength(3);

      // A reader who cannot see the department code does not see its history either.
      const viewer = await org.member('member', 'Viewer');
      await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
      const seen = await getPerson(viewer, made.id);
      expect(seen.person.departmentCode).toBeUndefined();
      expect(seen.activity.some((entry) => entry.verb === 'person.created')).toBe(true);
      expect(seen.activity.filter((entry) => entry.verb === 'person.department_changed')).toEqual([]);
    } finally {
      await org.destroy();
    }
  },
);
