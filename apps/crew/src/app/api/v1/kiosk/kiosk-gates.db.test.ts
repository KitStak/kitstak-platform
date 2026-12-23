/**
 * DYN-25 "Mobile and scanner screens", the Crew time clock tablet. Its routes take no session, so
 * each one is called here the way the tablet calls it, on a real workspace: another site, a missing,
 * wrong or revoked link, a person token of another tablet and a workspace that is not on full access
 * are all refused by the route itself, and a refused punch is not stored. Domain rules (PIN lock,
 * offline punches, sequence) are in `server/domain/clock.db.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { createDevice, revokeDevice } from '@/server/domain/kiosk-devices';
import { createPerson } from '@/server/domain/people';
import { hashPin } from '@/server/domain/pins';
import { ensureSetup } from '@/server/domain/settings';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { POST as identifyRoute } from './identify/route';
import { POST as photoRoute } from './photo/route';
import { POST as punchRoute } from './punch/route';
import { POST as stateRoute } from './state/route';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const ORIGIN = 'https://crew.test';
const PIN = '2468';

type Route = (request: Request) => Promise<Response>;
interface Envelope {
  data?: Record<string, unknown>;
  error?: { code: string };
}

it.runIf(!ready && process.env.CI === 'true')('needs a database in CI', () => {
  throw new Error('kiosk-gates.db.test.ts needs DATABASE_URL and a migrated crew schema in CI.');
});

describe.skipIf(!ready)(
  'Crew time clock tablet routes are gated on the server (DYN-25)',
  { timeout: 60_000 },
  () => {
    let org: TestOrg;
    let other: TestOrg;
    let owner: DomainContext;
    let siteId: string;
    let token: string;
    let otherToken: string;

    async function call(
      route: Route,
      link: string | null,
      body: object,
      origin = ORIGIN,
    ): Promise<{ status: number; body: Envelope }> {
      const headers: Record<string, string> = { 'content-type': 'application/json', origin };
      if (link) headers.authorization = `Kiosk ${link}`;
      const answer = await route(
        new Request(`${ORIGIN}/api/v1/kiosk/test`, { method: 'POST', headers, body: JSON.stringify(body) }),
      );
      return { status: answer.status, body: (await answer.json()) as Envelope };
    }
    const identify = async (link: string) => {
      const answer = await call(identifyRoute, link, { number: '3001', pin: PIN });
      const data = answer.body.data as { personToken?: string } | undefined;
      return String(data?.personToken);
    };
    /** Every call the tablet makes. */
    const calls = (personToken: string) =>
      [
        { name: 'roster', route: stateRoute, body: {} },
        { name: 'identify', route: identifyRoute, body: { number: '3001', pin: PIN } },
        { name: 'punch', route: punchRoute, body: { clientRef: randomUUID(), kind: 'in', personToken } },
        { name: 'photo', route: photoRoute, body: { clientRef: randomUUID(), jpegBase64: '/9j/4AAQ' } },
      ] as const;

    async function setPlan(target: TestOrg, plan: 'full' | 'read_only' | 'locked'): Promise<void> {
      await target.query(`delete from core.entitlements where org_id = $1 and module = 'crew'`, [
        target.orgId,
      ]);
      if (plan !== 'locked')
        await target.query(
          `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'crew', $2, $3, case when $2 = 'canceled' then now() - interval '1 minute' end)`,
          plan === 'full' ? [target.orgId, 'active', 'manual'] : [target.orgId, 'canceled', 'stripe'],
        );
      clearEntitlementsCache(target.orgId);
    }
    const punches = async () =>
      (await org.query('select 1 from crew.punches where org_id = $1', [org.orgId])).length;
    const makeDevice = (person: DomainContext, site: string, name: string) =>
      createDevice(person, {
        siteId: site,
        name,
        identifyMode: 'number_pin',
        photoOnPunch: false,
        defaultLanguage: 'en',
        idleSeconds: 20,
      });

    async function workspace(name: string) {
      const made = await createTestOrg(name);
      await setPlan(made, 'full');
      const person = await made.member('owner');
      const site = (await ensureSetup(person.orgId, { timezone: 'America/New_York' })).defaultSite.id;
      await createPerson(person, { number: '3001', firstName: 'Tab', lastName: 'Let', homeSiteId: site });
      await made.query('update crew.people set pin_hash = $1 where org_id = $2', [
        await hashPin(PIN),
        made.orgId,
      ]);
      return { made, person, site, token: (await makeDevice(person, site, 'Front door')).token };
    }

    beforeAll(async () => {
      // The plan rows decide, not the local allow all switch.
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      const first = await workspace('crew-tablet');
      ({ made: org, person: owner, site: siteId, token } = first);
      const second = await workspace('crew-tablet-other');
      ({ made: other, token: otherToken } = second);
    }, 180_000);

    beforeEach(async () => {
      await setPlan(org, 'full');
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await org?.destroy();
      await other?.destroy();
    });

    it('refuses every call from another site, and stores no punch', async () => {
      const personToken = await identify(token);
      for (const step of calls(personToken))
        expect((await call(step.route, token, step.body, 'https://other.test')).status, step.name).toBe(403);
      expect(await punches()).toBe(0);
    });

    it('refuses every call with a link that is missing, wrong or revoked', async () => {
      const personToken = await identify(token);
      const old = await makeDevice(owner, siteId, 'Old tablet');
      await revokeDevice(owner, old.id);
      for (const link of [null, 'x'.repeat(43), old.token])
        for (const step of calls(personToken))
          expect((await call(step.route, link, step.body)).status, step.name).toBe(404);
      expect(await punches()).toBe(0);
    });

    it('stores no punch for a person identified on the tablet of another workspace', async () => {
      const stranger = await identify(otherToken);
      expect(stranger.length).toBeGreaterThan(20);
      const answer = await call(punchRoute, token, {
        clientRef: randomUUID(),
        kind: 'in',
        personToken: stranger,
      });
      expect(answer.body.data?.status).not.toBe('saved');
      expect(await punches()).toBe(0);
    });

    it('is paused on a view only plan and closed when Crew is not in the plan, and stores no punch', async () => {
      const personToken = await identify(token);
      await setPlan(org, 'read_only');
      for (const step of calls(personToken)) {
        const answer = await call(step.route, token, step.body);
        expect(answer.status, step.name).toBe(402);
        expect(answer.body.error?.code).toBe('plan.read_only');
      }
      await setPlan(org, 'locked');
      for (const step of calls(personToken))
        expect((await call(step.route, token, step.body)).status, step.name).toBe(404);
      expect(await punches()).toBe(0);
    });

    it('serves the right link and person on a full plan', async () => {
      const personToken = await identify(token);
      expect((await call(stateRoute, token, {})).status).toBe(200);
      const answer = await call(punchRoute, token, { clientRef: randomUUID(), kind: 'in', personToken });
      expect(answer.body.data?.status).toBe('saved');
      expect(await punches()).toBe(1);
    });
  },
);
