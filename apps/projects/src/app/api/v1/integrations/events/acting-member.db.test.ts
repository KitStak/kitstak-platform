/** F-243: scheduled work runs as an active owner, never as a person whose membership is switched off. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eventWakeToken, EVENT_WAKE_HEADER } from '@kitstak/pm-bridge/wake';
import type { DomainContext } from '@/server/domain/_shared';
import { env } from '@/server/env';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const drain = vi.hoisted(() => vi.fn(async (_ctx: DomainContext) => 0));
vi.mock('@/server/integrations/events', () => ({
  drainIntegrationEvents: drain,
  orgsWithPendingEvents: async () => [],
}));

const ready = await databaseReady(['core.member']);

describe.skipIf(!ready)('Who the Projects scheduler acts as', () => {
  let org: TestOrg;
  const people: Record<string, string> = {};

  const setRole = (person: string, role: string) =>
    org.query('update core.member set role = $1 where organization_id = $2 and user_id = $3', [
      role,
      org.orgId,
      people[person],
    ]);
  const actor = async () => {
    drain.mockClear();
    const { POST } = await import('./route');
    const response = await POST(
      new Request('https://projects.test/api/v1/integrations/events', {
        method: 'POST',
        headers: { [EVENT_WAKE_HEADER]: eventWakeToken(env.BETTER_AUTH_SECRET ?? '', org.orgId) },
        body: JSON.stringify({ orgId: org.orgId }),
      }),
    );
    expect(response.status).toBe(200);
    return drain.mock.calls[0]?.[0].userId;
  };

  beforeAll(async () => {
    org = await createTestOrg('scheduler-actor');
    for (const [name, role] of [
      ['left', 'owner'],
      ['admin', 'admin'],
      ['owner', 'owner'],
      ['later', 'owner'],
    ] as const)
      people[name] = (await org.member(role, name)).userId;
  });
  afterAll(async () => org?.destroy());

  it('is the first active owner', async () => {
    expect(await actor()).toBe(people.left);
    await setRole('left', 'deactivated:owner');
    expect(await actor()).toBe(people.owner);
    await setRole('owner', 'member, Deactivated:owner');
    expect(await actor()).toBe(people.later);
  });

  it('is another active member when no owner is left, and nobody when everyone is switched off', async () => {
    await setRole('later', 'deactivated:owner');
    expect(await actor()).toBe(people.admin);
    await setRole('admin', 'deactivated:admin');
    expect(await actor()).toBeUndefined();
  });
});
