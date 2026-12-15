import { ensureSetup } from './settings';
import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { createPerson, updatePerson, getPerson, listPeople } from './people';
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
    const second = await createPerson(owner, { firstName: 'No', lastName: 'Department' });
    expect((await listPeople(owner, {})).departmentReview).toBeUndefined();
    expect((await listPeople(owner, {}, true)).departmentReview).toEqual([
      { id: second.id, reason: 'unassigned' },
    ]);
    expect((await listPeople(owner, { q: 'Dana' }, true)).departmentReview).toEqual([]);
    await org.query(
      "update core.catalog_entries set archived=true where org_id=$1 and kind='department' and code='QA'",
      [org.orgId],
    );
    expect((await listPeople(owner, { q: 'Dana' }, true)).departmentReview).toEqual([
      { id: made.id, reason: 'archived' },
    ]);
  } finally {
    await org.destroy();
  }
});
