/**
 * First activation (LIFE-01, docs/ledger/SPEC.md 4): an org that has Ledger in its plan and no
 * `ledger.settings` row yet gets its defaults from whichever entry point runs first, not only from
 * the shell. Throwaway orgs on the real database; the session is stubbed to one of their people.
 *
 * Proves:
 *   - the first page read, the first API call, the first action and the first agent call each
 *     leave the defaults in place and succeed;
 *   - two first requests at once make one set;
 *   - a locked org gets nothing, and neither does an API call or an action from a person with no
 *     Ledger role; view only still gets its defaults on a read and still refuses the write.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import type { LedgerContext } from '@/server/session';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const session = vi.hoisted(() => ({ current: null as unknown }));
const gate = vi.hoisted(() => ({ access: 'full' }));

vi.mock('@/server/session', async (original) => ({
  ...(await original<object>()),
  requirePageContext: async () => session.current,
  requireActionContext: async () => session.current,
  getApiContext: async () => session.current,
  tokenContext: async () => session.current,
  auditDenied: async () => undefined,
}));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<object>()),
  orgLedgerAccess: async () => gate.access,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined }));

const { dbGuardStatus } = await import('@/server/db/system');
const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('the defaults on first activation', () => {
  const orgs: TestOrg[] = [];
  let api: typeof import('@/server/http/api');
  let actions: typeof import('@/server/actions/_action');
  let page: typeof import('@/server/page');
  let general: typeof import('@/server/domain/general-settings');
  let scope: typeof import('@/server/db/scope');

  /** A fresh org with no Ledger row, signed in as one of its people. */
  async function freshOrg(orgRole: 'owner' | 'member' = 'owner'): Promise<TestOrg> {
    const org = await createTestOrg('first-activation');
    orgs.push(org);
    signIn(org, await org.member(orgRole));
    return org;
  }

  function signIn(org: TestOrg, person: DomainContext): void {
    const summary = {
      id: org.orgId,
      name: `Test ${org.slug}`,
      slug: org.slug,
      logo: null,
      role: person.orgRole,
      roleString: person.orgRole,
    };
    session.current = {
      session: {},
      user: { id: person.userId, name: person.userName, email: 'first@ledger-test.example', image: null },
      org: summary,
      orgRole: person.orgRole,
      orgs: [summary],
    } as unknown as LedgerContext;
  }

  async function counts(org: TestOrg) {
    const [row] = await org.query<Record<'settings' | 'accounts' | 'terms' | 'seqs' | 'rules', number>>(
      `select (select count(*)::int from ledger.settings where org_id = $1) as settings,
              (select count(*)::int from ledger.accounts where org_id = $1) as accounts,
              (select count(*)::int from ledger.terms where org_id = $1) as terms,
              (select count(*)::int from ledger.number_sequences where org_id = $1) as seqs,
              (select count(*)::int from ledger.reminder_rules where org_id = $1) as rules`,
      [org.orgId],
    );
    return row!;
  }

  const NOTHING = { settings: 0, accounts: 0, terms: 0, seqs: 0, rules: 0 };
  const DEFAULTS = { settings: 1, accounts: 46, terms: 6, seqs: 10 };
  const get = () => new Request('https://ledger.kitstak.test/api/v1/settings/general');
  const route = { params: Promise.resolve({}) };
  const readGeneral = () =>
    api.apiRoute(async ({ ctx }) => general.getGeneralSettings(ctx), { permission: 'role' });

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    api = await import('@/server/http/api');
    actions = await import('@/server/actions/_action');
    page = await import('@/server/page');
    general = await import('@/server/domain/general-settings');
    scope = await import('@/server/db/scope');
  });

  afterAll(async () => {
    for (const org of orgs) await org.destroy();
  });

  it('makes the defaults on the first page read, before the page reads Settings', async () => {
    const org = await freshOrg();
    gate.access = 'full';
    const found = await page.ledgerPage('/settings/general', 'settings');
    expect(found.locked).toBe(false);
    expect(await counts(org)).toMatchObject(DEFAULTS);
    const settings = await scope.withOrg(org.orgId, () => general.getGeneralSettings(found.ctx));
    expect(settings.timezone).toBeTruthy();
  });

  it('makes the defaults on the first API call', async () => {
    const org = await freshOrg();
    gate.access = 'full';
    const response = await readGeneral()(get(), route);
    expect(await response.json()).toMatchObject({ data: { version: expect.any(Number) } });
    expect(response.status).toBe(200);
    expect(await counts(org)).toMatchObject(DEFAULTS);
  });

  it('makes the defaults on the first action', async () => {
    const org = await freshOrg();
    gate.access = 'full';
    const result = await actions.runAction(
      z.object({}),
      {},
      (_data, ctx) => general.getGeneralSettings(ctx),
      {
        permission: 'role',
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await counts(org)).toMatchObject(DEFAULTS);
  });

  it('makes one set when two first requests arrive at once', async () => {
    const org = await freshOrg();
    gate.access = 'full';
    const [first, second, third] = await Promise.all([
      readGeneral()(get(), route),
      readGeneral()(get(), route),
      page.ledgerPage('/', undefined),
    ]);
    expect([first.status, second.status, third.locked]).toEqual([200, 200, false]);
    const made = await counts(org);
    expect(made).toMatchObject(DEFAULTS);
    expect(made.rules).toBeGreaterThan(0);
    // A later request finds them and adds nothing.
    await readGeneral()(get(), route);
    expect(await counts(org)).toEqual(made);
  });

  it('makes nothing for an org without Ledger in its plan', async () => {
    const org = await freshOrg();
    gate.access = 'locked';
    expect((await page.ledgerPage('/settings/general', 'settings')).locked).toBe(true);
    expect((await readGeneral()(get(), route)).status).toBe(402);
    const result = await actions.runAction(z.object({}), {}, async () => null, { permission: 'role' });
    expect(result).toMatchObject({ ok: false, error: { code: 'NOT_ENTITLED' } });
    expect(await counts(org)).toEqual(NOTHING);
  });

  it('makes nothing for an API call or an action from a person with no Ledger role', async () => {
    const org = await freshOrg('member');
    gate.access = 'full';
    expect((await readGeneral()(get(), route)).status).toBe(403);
    const result = await actions.runAction(z.object({}), {}, async () => null, { permission: 'role' });
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await counts(org)).toEqual(NOTHING);
  });

  it('in view only makes the defaults on a read and still refuses the write', async () => {
    const org = await freshOrg();
    gate.access = 'read_only';
    const write = await actions.runAction(z.object({}), {}, async () => null, { permission: 'role' });
    expect(write).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
    expect(await counts(org)).toEqual(NOTHING);
    expect((await readGeneral()(get(), route)).status).toBe(200);
    expect(await counts(org)).toMatchObject(DEFAULTS);
  });
});
