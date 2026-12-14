import { ensureSetup } from './settings';
import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { createPerson, updatePerson, getPerson } from './people';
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
