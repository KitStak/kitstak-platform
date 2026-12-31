/**
 * DYN-25 "Mobile and scanner screens", the Pulse floor tablet. Its routes take no session, so each
 * one is called here the way the tablet calls it, on a real workspace: another site, a wrong, wall
 * or revoked link, a forged session and a workspace that is not on full access are all refused by
 * the route itself, and a refused entry is not stored. Domain rules (PIN lock, one save per entry)
 * are in `server/domain/floor.db.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import type { DomainContext } from '@/server/domain/_shared';
import {
  createClient,
  createDeviceLink,
  createJob,
  listProduction,
  revokeDeviceLink,
  setKioskPin,
} from '@/server/domain';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { POST as jobsRoute } from './jobs/route';
import { POST as productionRoute } from './production/route';
import { POST as stateRoute } from './state/route';
import { POST as unlockRoute } from './unlock/route';

/**
 * A session with a wrong signature. The first character of the signature changes: the last one also holds two
 * bits that are not read, so another last character can still be the same signature.
 */
const withWrongSignature = (session: string): string =>
  session.replace(
    /\.([^.])([^.]*)$/,
    (_all, first: string, rest: string) => `.${first === 'A' ? 'B' : 'A'}${rest}`,
  );

const ready = await databaseReady();
const ORIGIN = 'https://pulse.test';
const PIN = '4821';

type Route = (request: Request) => Promise<Response>;
interface Envelope {
  data?: Record<string, unknown>;
  error?: { code: string };
}

it.runIf(!ready && process.env.CI === 'true')('needs a database in CI', () => {
  throw new Error('kiosk-gates.db.test.ts needs DATABASE_URL and a migrated pulse schema in CI.');
});

describe.skipIf(!ready)(
  'Pulse floor tablet routes are gated on the server (DYN-25)',
  { timeout: 60_000 },
  () => {
    let org: TestOrg;
    let other: TestOrg;
    let owner: DomainContext;
    let jobId: string;
    let token: string;
    let session: string;
    let otherToken: string;

    async function call(
      route: Route,
      body: object,
      origin = ORIGIN,
    ): Promise<{ status: number; body: Envelope }> {
      const answer = await route(
        new Request(`${ORIGIN}/api/v1/kiosk/test`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin,
            // The limiter counts per address: each call here is its own.
            'x-forwarded-for': randomUUID(),
          },
          body: JSON.stringify(body),
        }),
      );
      return { status: answer.status, body: (await answer.json()) as Envelope };
    }
    /** Every call the tablet makes, with the given link and session. */
    const calls = (link: string, signed: string) =>
      [
        { name: 'lock screen', route: stateRoute, body: { token: link }, needsSession: false },
        {
          name: 'unlock',
          route: unlockRoute,
          body: { token: link, userId: owner.userId, pin: PIN },
          needsSession: false,
        },
        { name: 'job cards', route: jobsRoute, body: { token: link, session: signed }, needsSession: true },
        {
          name: 'log work',
          route: productionRoute,
          body: {
            token: link,
            session: signed,
            clientRef: randomUUID(),
            jobId,
            unitsGood: '5',
            headcount: '1',
            hoursEach: '1',
          },
          needsSession: true,
        },
      ] as const;

    async function setPlan(plan: 'full' | 'read_only' | 'locked'): Promise<void> {
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'pulse'`, [org.orgId]);
      if (plan !== 'locked')
        await org.query(
          `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'pulse', $2, $3, case when $2 = 'canceled' then now() - interval '1 minute' end)`,
          plan === 'full' ? [org.orgId, 'active', 'manual'] : [org.orgId, 'canceled', 'stripe'],
        );
      clearEntitlementsCache(org.orgId);
    }
    const logged = async () => (await listProduction(owner, { jobId })).length;

    async function workspace(name: string) {
      const made = await createTestOrg(name);
      await made.query(
        // Crew is not on full access here: while it is, Pulse tablets are off (OR-92).
        `insert into core.entitlements (org_id, module, status, source, current_period_end) values
       ($1, 'pulse', 'active', 'manual', null),
       ($1, 'crew', 'trialing', 'trial', now() - interval '2 days')`,
        [made.orgId],
      );
      clearEntitlementsCache(made.orgId);
      const person = await made.member('owner');
      const client = await createClient(person, { name: 'Tablet client' });
      const job = await createJob(person, {
        clientId: client.id,
        name: 'Tablet work',
        status: 'active',
        plannedUnits: '100',
        unitPrice: '2.0000',
      });
      await setKioskPin(person, person.userId, PIN);
      const link = await createDeviceLink(person, { kind: 'kiosk', name: 'Tablet' });
      return { made, person, jobId: job.id, token: link.token };
    }

    beforeAll(async () => {
      // The plan rows decide, not the local allow all switch.
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      const first = await workspace('pulse-tablet');
      ({ made: org, person: owner, jobId, token } = first);
      const second = await workspace('pulse-tablet-other');
      ({ made: other, token: otherToken } = second);
      const unlocked = await call(unlockRoute, { token, userId: owner.userId, pin: PIN });
      session = String(unlocked.body.data?.session);
    }, 180_000);

    beforeEach(async () => {
      await setPlan('full');
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await org?.destroy();
      await other?.destroy();
    });

    it('refuses every call from another site, and logs nothing', async () => {
      const before = await logged();
      for (const step of calls(token, session))
        expect((await call(step.route, step.body, 'https://other.test')).status, step.name).toBe(403);
      expect(await logged()).toBe(before);
    });

    it('refuses every call with a link that is wrong, for a wall screen or revoked', async () => {
      const before = await logged();
      const wall = await createDeviceLink(owner, { kind: 'wall', name: 'Wall' });
      const old = await createDeviceLink(owner, { kind: 'kiosk', name: 'Old tablet' });
      await revokeDeviceLink(owner, old.link.id);
      for (const link of ['x'.repeat(43), wall.token, old.token])
        for (const step of calls(link, session))
          expect((await call(step.route, step.body)).status, step.name).toBe(404);
      expect(await logged()).toBe(before);
    });

    it('refuses a session that is forged or belongs to the tablet of another workspace', async () => {
      const before = await logged();
      const forged = withWrongSignature(session);
      for (const step of calls(token, forged).filter((entry) => entry.needsSession))
        expect((await call(step.route, step.body)).status, step.name).toBe(401);
      for (const step of calls(otherToken, session).filter((entry) => entry.needsSession))
        expect((await call(step.route, step.body)).status, `${step.name}, other workspace`).toBe(401);
      // A person of this workspace cannot unlock a tablet of the other one, right PIN or not.
      expect((await call(unlockRoute, { token: otherToken, userId: owner.userId, pin: PIN })).status).toBe(
        403,
      );
      expect(await logged()).toBe(before);
    });

    it.each(['read_only', 'locked'] as const)(
      'closes an unlocked tablet when the plan is %s, and logs nothing',
      async (plan) => {
        const before = await logged();
        await setPlan(plan);
        for (const step of calls(token, session)) {
          const answer = await call(step.route, step.body);
          expect(answer.status, step.name).toBe(404);
          expect(answer.body.error?.code).toBe('NOT_FOUND');
        }
        await setPlan('full');
        expect(await logged()).toBe(before);
      },
    );

    it('serves the right link and person on a full plan', async () => {
      const before = await logged();
      for (const step of calls(token, session))
        expect((await call(step.route, step.body)).status, step.name).toBe(200);
      expect(await logged()).toBe(before + 1);
    });
  },
);
