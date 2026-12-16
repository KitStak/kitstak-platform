/**
 * Devices and agency links work only while Crew is at full access (LC-7, SL-4). In view only the
 * kiosk is paused (the org's own tablet says why) and the agency link answers a neutral "not
 * available right now" (agency staff are outsiders); when Crew is not in the plan both answer
 * "This link is not active." Nothing is written in either case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked';

const ORG = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';

const state = vi.hoisted(() => ({
  access: 'full' as Access | 'error',
  writes: 0,
}));

vi.mock('@/server/db', () => {
  const row = {
    // Kiosk lookup.
    device: {
      id: 'device',
      orgId: '11111111-1111-4111-8111-111111111111',
      siteId: 'site',
      name: 'Front door',
      identifyMode: 'badge',
      photoOnPunch: false,
      defaultLanguage: 'en',
      idleSeconds: 30,
      keyVersion: 1,
      publicKey: 'pk',
      privateKeyEnc: 'sk',
      clockSkewSeconds: null,
    },
    siteName: 'Main',
    timezone: 'UTC',
    // Agency lookup.
    id: 'link',
    orgId: '11111111-1111-4111-8111-111111111111',
    orgSlug: 'kitstak',
    agencyName: 'Temps Inc',
    maxPeople: 10,
    agencyLinksOn: true,
    n: 0,
  };
  const chain: Record<string, unknown> = {};
  for (const name of ['select', 'from', 'innerJoin', 'leftJoin', 'where', 'limit', 'orderBy'])
    chain[name] = () => chain;
  chain.then = (resolve: (rows: unknown) => void) => resolve([row]);
  return {
    db: {
      ...chain,
      transaction: async () => {
        state.writes += 1;
        return { received: 1 };
      },
    },
  };
});
vi.mock('@/server/db/scope', async (original) => ({
  ...(await original<typeof import('@/server/db/scope')>()),
  asSystem: (_reason: string, run: () => unknown) => run(),
  withOrg: (_orgId: string, run: () => unknown) => run(),
}));
vi.mock('@/server/entitlements', () => ({
  orgCrewAccess: vi.fn(async () => {
    if (state.access === 'error') throw new Error('entitlements down');
    return state.access;
  }),
}));

const { findDevice, kioskPunch, lookupDevice, KIOSK_NOT_ACTIVE, KIOSK_PAUSED } =
  await import('./kiosk-public');
const { readPublicLink, submitAgencyRows, LINK_NOT_ACTIVE, LINK_PAUSED } = await import('./agency-public');

/** An en dash, an em dash, or two hyphens in a row: none may appear in copy. */
const DASHES = new RegExp('[\\u2013\\u2014]|-{2}');
const punchIn = () => kioskPunch(TOKEN, { clientRef: 'punch-0001', kind: 'in' });
const sendRows = () => submitAgencyRows(TOKEN, [{ firstName: 'Ana', lastName: 'Ruiz' }], '203.0.113.9');

describe('Crew devices and agency links need full access', () => {
  beforeEach(() => {
    state.access = 'full';
    state.writes = 0;
  });

  it('denies a non-clock permission on a valid device before writing', async () => {
    await expect(
      kioskPunch(TOKEN, { clientRef: 'punch-0002', kind: 'in' }, 'crew.kiosks.manage'),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(state.writes).toBe(0);
  });

  it('a kiosk works at full access', async () => {
    expect(await findDevice(TOKEN)).toMatchObject({ id: 'device', orgId: ORG });
    expect(await lookupDevice(TOKEN)).toMatchObject({ paused: false });
  });

  it('a kiosk is paused in view only, with the plan message, and writes nothing', async () => {
    state.access = 'read_only';
    expect(await findDevice(TOKEN)).toBeNull();
    expect(await lookupDevice(TOKEN)).toMatchObject({ paused: true });
    await expect(punchIn()).rejects.toMatchObject({ code: 'plan.read_only', message: KIOSK_PAUSED });
    expect(state.writes).toBe(0);
  });

  it('a kiosk is not active when Crew is not in the plan', async () => {
    state.access = 'locked';
    expect(await lookupDevice(TOKEN)).toBeNull();
    await expect(punchIn()).rejects.toMatchObject({ code: 'NOT_FOUND', message: KIOSK_NOT_ACTIVE });
    expect(state.writes).toBe(0);
  });

  it('an agency link takes people at full access', async () => {
    expect(await readPublicLink(TOKEN)).toMatchObject({ siteName: 'Main', agencyName: 'Temps Inc' });
    await expect(sendRows()).resolves.toEqual({ received: 1 });
    expect(state.writes).toBe(1);
  });

  it('an agency link is paused in view only, stores nothing and never tells the agency why', async () => {
    state.access = 'read_only';
    expect(await readPublicLink(TOKEN)).toEqual({ paused: true });
    // Agency staff are outsiders: no plan code (402 `plan.read_only`) and no plan words.
    await expect(sendRows()).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404, message: LINK_PAUSED });
    expect(LINK_PAUSED).toBe(
      'This link is not available right now. Contact the company that sent it to you.',
    );
    expect(LINK_PAUSED).not.toMatch(/plan|crew|workspace|paused/i);
    expect(state.writes).toBe(0);
  });

  it('an agency link is not active when Crew is not in the plan', async () => {
    state.access = 'locked';
    expect(await readPublicLink(TOKEN)).toBeNull();
    await expect(sendRows()).rejects.toMatchObject({ code: 'NOT_FOUND', message: LINK_NOT_ACTIVE });
    expect(state.writes).toBe(0);
  });

  it('a failed access read refuses the kiosk and the agency link and writes nothing', async () => {
    state.access = 'error';
    expect(await findDevice(TOKEN).catch(() => null)).toBeNull();
    await expect(punchIn()).rejects.toThrow('entitlements down');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await readPublicLink(TOKEN)).toBeNull();
    await expect(sendRows()).rejects.toThrow('entitlements down');
    expect(state.writes).toBe(0);
  });

  it('the paused messages are plain sentences with no dashes', () => {
    for (const text of [KIOSK_PAUSED, LINK_PAUSED]) expect(text).not.toMatch(DASHES);
  });
});
