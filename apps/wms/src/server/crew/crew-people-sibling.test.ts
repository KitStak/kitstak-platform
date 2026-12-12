/**
 * Crew names and who is on site under the sibling rule (CR-4, F-127): both are display reads, so a
 * view only Crew still answers; a locked Crew reads as absent and the warehouse keeps its own names.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeExecutor } from '@kitstak/crew-bridge';

type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({ access: 'full' as Access, bridgeReads: 0 }));

vi.mock('@/server/auth/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    wmsSiblingLevel: async (_db: unknown, _org: string, _module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access, use),
  };
});
vi.mock('@kitstak/crew-bridge', () => ({
  getPeopleForWmsUsers: async () => {
    mocks.bridgeReads += 1;
    return [{ wmsUserId: 'u1', name: 'Annie Ruiz' }];
  },
  getWhoIsOnSite: async () => {
    mocks.bridgeReads += 1;
    return { available: true, rows: [{ personId: 'p1', name: 'Annie Ruiz' }] };
  },
}));

const { crewNamesForWmsUsers, crewOnSite } = await import('./crew-people');
const ORG = '11111111-1111-4111-8111-111111111111';
const source = async () => ({}) as BridgeExecutor;

describe('Crew reads by Crew access', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.bridgeReads = 0;
  });

  it('a full Crew names people and shows who is on site', async () => {
    expect([...(await crewNamesForWmsUsers(ORG, ['u1'], source))]).toEqual([['u1', 'Annie Ruiz']]);
    expect((await crewOnSite(ORG, null, source)).available).toBe(true);
  });

  it('a view only Crew still names people and shows who is on site (AF-18)', async () => {
    mocks.access = 'read_only';
    expect([...(await crewNamesForWmsUsers(ORG, ['u1'], source))]).toEqual([['u1', 'Annie Ruiz']]);
    expect(await crewOnSite(ORG, null, source)).toMatchObject({ available: true });
  });

  it('a locked Crew reads as absent and is never queried', async () => {
    mocks.access = 'locked';
    expect((await crewNamesForWmsUsers(ORG, ['u1'], source)).size).toBe(0);
    expect(await crewOnSite(ORG, null, source)).toEqual({ available: false });
    expect(mocks.bridgeReads).toBe(0);
  });
});
