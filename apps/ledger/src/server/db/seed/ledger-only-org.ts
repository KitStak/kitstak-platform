/**
 * The `ledger-only` seed org (docs/ledger/SPEC.md 11): a workspace that has KitStak Ledger and
 * nothing else, so every reader proves it fails soft without WMS, CRM, Projects or Pulse rows.
 * This step makes the shared `core` rows Ledger itself never owns in a real workspace: the org, its
 * two people (one owner, one bookkeeper) with a sign in, and its 4 typed customers. Idempotent: a
 * second run finds every row by its natural key and adds only what is missing. Dev only.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';

export const LEDGER_ONLY_SLUG = 'ledger-only';
/** Fixed, so a reseed keeps the id the e2e flows read (e2e/support/env.ts). */
export const LEDGER_ONLY_ORG_ID = '5f0e2c4b-7d1a-4c8e-b3f6-1a9d2e7c4b10';
/** Same dev only default as the WMS seed (apps/wms/src/server/db/seed/access.ts); SEED_PASSWORD wins. */
const DEV_PASSWORD_FALLBACK = 'KitStak!demo2026';

const PEOPLE = [
  { email: 'owner@ledger-only.example', name: 'Rosa Patel', orgRole: 'owner' },
  { email: 'books@ledger-only.example', name: 'Sam Ortiz', orgRole: 'member' },
] as const;

const CUSTOMERS = [
  { code: 'JNP', name: 'Juniper Goods', phone: '(802) 555-0141' },
  { code: 'ORC', name: 'Orchard Lane Foods', phone: '(509) 555-0177' },
  { code: 'TDL', name: 'Tideline Supply', phone: '(207) 555-0123' },
  { code: 'BRK', name: 'Brick and Kiln Pottery', phone: '(918) 555-0190' },
] as const;

export interface LedgerOnlyOrg {
  readonly orgId: string;
  readonly made: { readonly org: boolean; readonly people: number; readonly customers: number };
}

async function ensurePerson(
  email: string,
  name: string,
  passwordHash: string,
): Promise<{ id: string; made: boolean }> {
  const found = await db.execute<{ id: string }>(
    sql`select id from core."user" where lower(email) = ${email} limit 1`,
  );
  if (found.rows[0]) return { id: found.rows[0].id, made: false };
  const id = randomUUID();
  await db.execute(
    sql`insert into core."user" (id, name, email, email_verified, created_at, updated_at) values (${id}::uuid, ${name}, ${email}, true, now(), now())`,
  );
  await db.execute(
    sql`insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
        values (${randomUUID()}::uuid, ${id}, 'credential', ${id}::uuid, ${passwordHash}, now(), now())`,
  );
  return { id, made: true };
}

/** Makes (or finds) the org, its owner and bookkeeper, and its 4 customers. */
export async function ensureLedgerOnlyOrg(): Promise<LedgerOnlyOrg> {
  if (process.env.NODE_ENV === 'production')
    throw new Error('The ledger-only seed is for local databases only.');
  const passwordHash = await hashPassword(process.env.SEED_PASSWORD || DEV_PASSWORD_FALLBACK);
  return asSystem('seed: make the ledger-only org, its people and customers', async () => {
    const existing = await db.execute<{ id: string }>(
      sql`select id from core.organization where slug = ${LEDGER_ONLY_SLUG} limit 1`,
    );
    let orgId = existing.rows[0]?.id ?? null;
    const madeOrg = orgId === null;
    if (!orgId) {
      orgId = LEDGER_ONLY_ORG_ID;
      await db.execute(
        sql`insert into core.organization (id, name, slug, created_at, metadata)
            values (${orgId}::uuid, 'Juniper Street Supply', ${LEDGER_ONLY_SLUG}, now(), ${JSON.stringify({ demo: true, apps: ['ledger'] })})`,
      );
    }
    let people = 0;
    for (const person of PEOPLE) {
      const { id, made } = await ensurePerson(person.email, person.name, passwordHash);
      if (made) people += 1;
      await db.execute(
        sql`insert into core.member (id, organization_id, user_id, role, created_at)
            select ${randomUUID()}::uuid, ${orgId}::uuid, ${id}::uuid, ${person.orgRole}, now()
             where not exists (select 1 from core.member where organization_id = ${orgId}::uuid and user_id = ${id}::uuid)`,
      );
    }
    let customers = 0;
    for (const customer of CUSTOMERS) {
      const result = await db.execute<{ id: string }>(
        sql`insert into core.customers (org_id, code, name, phone) values (${orgId}::uuid, ${customer.code}, ${customer.name}, ${customer.phone})
            on conflict (org_id, code) do nothing returning id`,
      );
      customers += result.rows.length;
    }
    return { orgId, made: { org: madeOrg, people, customers } };
  });
}
