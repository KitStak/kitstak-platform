/**
 * The shared `core` rows a small Crew story needs before the Crew seed runs (docs/crew/SPEC.md 10).
 *   - `crew-only`: a new workspace with KitStak Crew and nothing else ("Harbor Lane Co-Packing"), its
 *     owner and floor supervisor with a sign in. Crew never owns these rows in a real workspace; the
 *     seed makes them so the app can be shown working alone.
 *   - every seeded org gets a manual `crew` grant in core.entitlements, so the Portal tile and the
 *     paid plan check open Crew without the dev allow all switch.
 * Idempotent: rows are found by their natural keys. Local databases only: refuses production.
 */
import 'server-only';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { isProductionSeedTarget, resolveSeedPassword } from '@kitstak/db/seed-target';
import { grantModule, type EntitlementsDb } from '@kitstak/entitlements';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

export const CREW_ONLY_SLUG = 'crew-only';
/** Fixed, so a reseed keeps the id a browser check reads. */
export const CREW_ONLY_ORG_ID = '7c2e9a14-3b5d-4f60-8e21-9d4c6a1b0e37';
/** The same dev only default as the WMS seed (apps/wms/src/server/db/seed/access.ts); SEED_PASSWORD wins. */
const DEV_PASSWORD_FALLBACK = 'KitStak!demo2026';

export const CREW_ONLY_PEOPLE = [
  { email: 'owner@crew-only.example', name: 'Dana Whitfield', orgRole: 'owner' },
  { email: 'floor@crew-only.example', name: 'Marisol Reyes', orgRole: 'member' },
] as const;

async function ensureUser(email: string, name: string, passwordHash: string): Promise<string> {
  const found = await db.execute<{ id: string }>(
    sql`select id from core."user" where lower(email) = ${email} limit 1`,
  );
  if (found.rows[0]) return found.rows[0].id;
  const id = randomUUID();
  await db.execute(
    sql`insert into core."user" (id, name, email, email_verified, created_at, updated_at) values (${id}::uuid, ${name}, ${email}, true, now(), now())`,
  );
  await db.execute(
    sql`insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
        values (${randomUUID()}::uuid, ${id}, 'credential', ${id}::uuid, ${passwordHash}, now(), now())`,
  );
  return id;
}

/** Makes (or finds) the crew-only workspace and its two people. Returns the org id. */
export async function ensureCrewOnlyOrg(): Promise<{ readonly orgId: string; readonly made: boolean }> {
  if (isProductionSeedTarget()) throw new Error('The Crew seed never runs in production.');
  const passwordHash = await hashPassword(
    resolveSeedPassword({ given: process.env.SEED_PASSWORD, devDefault: DEV_PASSWORD_FALLBACK }),
  );
  return asSystem('seed: make the crew-only workspace and its people', async () => {
    const existing = await db.execute<{ id: string }>(
      sql`select id from core.organization where slug = ${CREW_ONLY_SLUG} limit 1`,
    );
    const orgId = existing.rows[0]?.id ?? CREW_ONLY_ORG_ID;
    const made = !existing.rows[0];
    if (made) {
      await db.execute(
        sql`insert into core.organization (id, name, slug, created_at, metadata)
            values (${orgId}::uuid, 'Harbor Lane Co-Packing', ${CREW_ONLY_SLUG}, now(), ${JSON.stringify({ demo: true, apps: ['crew'] })})`,
      );
    }
    for (const person of CREW_ONLY_PEOPLE) {
      const userId = await ensureUser(person.email, person.name, passwordHash);
      await db.execute(
        sql`insert into core.member (id, organization_id, user_id, role, created_at)
            select ${randomUUID()}::uuid, ${orgId}::uuid, ${userId}::uuid, ${person.orgRole}, now()
             where not exists (select 1 from core.member where organization_id = ${orgId}::uuid and user_id = ${userId}::uuid)`,
      );
    }
    return { orgId, made };
  });
}

/** A manual Crew grant for a seeded org (never billed, never changed by trials or webhooks). */
export async function grantSeedCrew(orgId: string): Promise<void> {
  if (isProductionSeedTarget()) throw new Error('The Crew seed never runs in production.');
  await asSystem('seed: grant Crew to a demo workspace', () =>
    grantModule(db as unknown as EntitlementsDb, orgId, 'crew'),
  );
}
