/** F-243: scheduled work runs as an active owner, never as a person whose membership is switched off. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = await databaseReady();

describe.skipIf(!ready)('Who the Pulse scheduler acts as', () => {
  let org: TestOrg;
  const people: Record<string, string> = {};

  const setRole = (person: string, role: string) =>
    org.query('update core.member set role = $1 where organization_id = $2 and user_id = $3', [
      role,
      org.orgId,
      people[person],
    ]);
  const actor = async () => (await (await import('./cron')).systemContext(org.orgId))?.userId;

  beforeAll(async () => {
    org = await createTestOrg('scheduler-actor');
    for (const [name, role] of [
      ['left', 'owner'],
      ['admin', 'admin'],
      ['owner', 'owner'],
    ] as const)
      people[name] = (await org.member(role, name)).userId;
  });
  afterAll(async () => org?.destroy());

  it('is the first active owner, then another active member, then nobody', async () => {
    expect(await actor()).toBe(people.left);
    await setRole('left', 'deactivated:owner');
    expect(await actor()).toBe(people.owner);
    await setRole('owner', 'member, Deactivated:owner');
    expect(await actor()).toBe(people.admin);
    await setRole('admin', 'deactivated:admin');
    expect(await actor()).toBeUndefined();
  });
});
