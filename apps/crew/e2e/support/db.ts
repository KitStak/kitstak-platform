/**
 * Test people for the clock flows, kept apart from the seeded story: numbers 9901 to 9909 at MLT1,
 * PIN 2468 (the seeded PIN hash is copied), no shifts. Before each flow their clock rows are purged
 * (`crew.allow_purge`, the same bypass the unit tests use) and their PIN lock is cleared, so a flow
 * always starts with the person not clocked in. The phone clock person is linked to a test login
 * (`e2e.clock@kitstak.io`, a plain member with the seed password). `removeTestPeople` takes it all away.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { databaseUrl, ORG_SLUG, SITE_CODE } from './env';

export interface TestPerson {
  readonly number: string;
  readonly firstName: string;
  readonly language: 'en' | 'es';
}

export const KIOSK_EN: TestPerson = { number: '9901', firstName: 'Kira', language: 'en' };
export const KIOSK_ES: TestPerson = { number: '9902', firstName: 'Paloma', language: 'es' };
export const KIOSK_LOCK: TestPerson = { number: '9903', firstName: 'Lockie', language: 'en' };
export const OFFLINE_A: TestPerson = { number: '9904', firstName: 'Otto', language: 'en' };
export const OFFLINE_B: TestPerson = { number: '9905', firstName: 'Ofelia', language: 'en' };
export const PHONE: TestPerson = { number: '9909', firstName: 'Phoebe', language: 'en' };
const ALL = [KIOSK_EN, KIOSK_ES, KIOSK_LOCK, OFFLINE_A, OFFLINE_B, PHONE];
const NUMBERS = ALL.map((person) => person.number);

export const PHONE_EMAIL = 'e2e.clock@kitstak.io';

export async function withDb<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

interface Basics {
  readonly orgId: string;
  readonly siteId: string;
}

async function basics(client: Client): Promise<Basics> {
  const { rows } = await client.query<Basics>(
    `select o.id as "orgId", s.id as "siteId" from core.organization o
       join crew.sites s on s.org_id = o.id and upper(s.code) = $2 and s.deleted_at is null
      where o.slug = $1`,
    [ORG_SLUG, SITE_CODE],
  );
  if (!rows[0])
    throw new Error(`No ${ORG_SLUG} org with site ${SITE_CODE}. Run pnpm -F kitstak-crew db:seed first.`);
  return rows[0];
}

/** The seeded time clock link for MLT1 (the same derivation as the Phase 3 seed). */
export async function kioskPath(): Promise<string> {
  return withDb(async (client) => {
    const { orgId } = await basics(client);
    const token = createHash('sha256')
      .update(`kitstak-crew-seed-kiosk:${orgId}:${SITE_CODE}`)
      .digest('base64url')
      .slice(0, 43);
    const hash = createHash('sha256').update(token).digest('hex');
    const { rows } = await client.query(
      `select 1 from crew.kiosk_devices where org_id = $1 and token_hash = $2 and revoked_at is null and deleted_at is null`,
      [orgId, hash],
    );
    if (rows.length === 0)
      throw new Error('The seeded MLT1 time clock is missing. Run pnpm -F kitstak-crew db:seed.');
    return `/kiosk/t/${token}`;
  });
}

async function purgeClockRows(client: Client, orgId: string, personIds: readonly string[]): Promise<void> {
  if (personIds.length === 0) return;
  await client.query('begin');
  try {
    await client.query(`set local crew.allow_purge = 'on'`);
    await client.query(
      `update crew.punches set superseded_by_edit_id = null where org_id = $1 and person_id = any($2::uuid[])`,
      [orgId, personIds],
    );
    await client.query(`delete from crew.punch_edits where org_id = $1 and person_id = any($2::uuid[])`, [
      orgId,
      personIds,
    ]);
    await client.query(`delete from crew.time_segments where org_id = $1 and person_id = any($2::uuid[])`, [
      orgId,
      personIds,
    ]);
    await client.query(`delete from crew.time_days where org_id = $1 and person_id = any($2::uuid[])`, [
      orgId,
      personIds,
    ]);
    await client.query(`delete from crew.punches where org_id = $1 and person_id = any($2::uuid[])`, [
      orgId,
      personIds,
    ]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

async function testPersonIds(client: Client, orgId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `select id from crew.people where org_id = $1 and number = any($2::text[])`,
    [orgId, NUMBERS],
  );
  return rows.map((row) => row.id);
}

/** The test login for the phone clock: a member of the org with the seed password (its hash is copied). */
async function ensurePhoneUser(client: Client, orgId: string): Promise<string> {
  const found = await client.query<{ id: string }>(`select id from core."user" where email = $1`, [
    PHONE_EMAIL,
  ]);
  let userId = found.rows[0]?.id;
  if (!userId) {
    userId = randomUUID();
    await client.query(
      `insert into core."user" (id, name, email, email_verified) values ($1, 'Phoebe Clocktest', $2, true)`,
      [userId, PHONE_EMAIL],
    );
  }
  const account = await client.query(
    `select 1 from core.account where user_id = $1 and provider_id = 'credential'`,
    [userId],
  );
  if (account.rows.length === 0) {
    const hash = await client.query<{ password: string }>(
      `select a.password from core.account a join core."user" u on u.id = a.user_id where u.email = 'admin@kitstak.io' and a.provider_id = 'credential'`,
    );
    if (!hash.rows[0]?.password)
      throw new Error('The seeded admin@kitstak.io login is missing. Run the WMS seed first.');
    await client.query(
      `insert into core.account (id, account_id, provider_id, user_id, password, updated_at) values ($1, $2, 'credential', $3, $4, now())`,
      [randomUUID(), userId, userId, hash.rows[0].password],
    );
  }
  const member = await client.query(`select 1 from core.member where organization_id = $1 and user_id = $2`, [
    orgId,
    userId,
  ]);
  if (member.rows.length === 0)
    await client.query(
      `insert into core.member (id, organization_id, user_id, role, created_at) values ($1, $2, $3, 'member', now())`,
      [randomUUID(), orgId, userId],
    );
  return userId;
}

/** Makes (or resets) every test person: not clocked in, no PIN lock, PIN 2468. */
export async function resetTestPeople(): Promise<void> {
  await withDb(async (client) => {
    const { orgId, siteId } = await basics(client);
    const pin = await client.query<{ pin_hash: string }>(
      `select pin_hash from crew.people where org_id = $1 and number = '1001' and pin_hash is not null`,
      [orgId],
    );
    if (!pin.rows[0]) throw new Error('Seeded person 1001 has no PIN. Run pnpm -F kitstak-crew db:seed.');
    const userId = await ensurePhoneUser(client, orgId);
    for (const person of ALL) {
      await client.query(
        `insert into crew.people (org_id, number, first_name, last_name, home_site_id, language, pin_hash, pin_set_at, user_id, notes)
         values ($1, $2, $3, 'Clocktest', $4, $5, $6, now(), $7, 'Made by the Crew browser checks (apps/crew/e2e). Safe to remove.')
         on conflict do nothing`,
        [
          orgId,
          person.number,
          person.firstName,
          siteId,
          person.language,
          pin.rows[0].pin_hash,
          person === PHONE ? userId : null,
        ],
      );
      await client.query(
        `update crew.people set status = 'active', deleted_at = null, home_site_id = $3, language = $4, pin_hash = $5, pin_fails = 0, pin_locked_until = null, user_id = $6
          where org_id = $1 and number = $2`,
        [
          orgId,
          person.number,
          siteId,
          person.language,
          pin.rows[0].pin_hash,
          person === PHONE ? userId : null,
        ],
      );
    }
    await purgeClockRows(client, orgId, await testPersonIds(client, orgId));
  });
}

/** Sets the org's phone clock fence mode and returns the one it had. */
export async function setFenceMode(mode: 'off' | 'flag' | 'block'): Promise<string> {
  return withDb(async (client) => {
    const { orgId } = await basics(client);
    const before = await client.query<{ fence_mode: string }>(
      `select fence_mode from crew.settings where org_id = $1`,
      [orgId],
    );
    await client.query(`update crew.settings set fence_mode = $2 where org_id = $1`, [orgId, mode]);
    return before.rows[0]?.fence_mode ?? 'flag';
  });
}

/** The MLT1 fence pin (lat, lng, radius in meters). */
export async function fenceOf(): Promise<{
  readonly lat: number;
  readonly lng: number;
  readonly radiusM: number;
}> {
  return withDb(async (client) => {
    const { orgId, siteId } = await basics(client);
    const { rows } = await client.query<{ lat: string | null; lng: string | null; radius: number }>(
      `select geo_lat as lat, geo_lng as lng, fence_radius_m as radius from crew.sites where org_id = $1 and id = $2`,
      [orgId, siteId],
    );
    const row = rows[0];
    if (!row?.lat || !row.lng) throw new Error('MLT1 has no fence pin. Run pnpm -F kitstak-crew db:seed.');
    return { lat: Number(row.lat), lng: Number(row.lng), radiusM: row.radius };
  });
}

export interface PunchFact {
  readonly kind: string;
  readonly clientRef: string | null;
  readonly source: string;
  readonly insideFence: boolean | null;
  readonly distanceM: number | null;
}

/** Every punch stored for a test person, oldest first. */
export async function punchesOf(person: TestPerson): Promise<PunchFact[]> {
  return withDb(async (client) => {
    const { orgId } = await basics(client);
    const { rows } = await client.query<PunchFact>(
      `select p.kind, p.client_ref as "clientRef", p.source, p.inside_fence as "insideFence", p.fence_distance_m as "distanceM"
         from crew.punches p join crew.people pe on pe.org_id = p.org_id and pe.id = p.person_id
        where p.org_id = $1 and pe.number = $2 order by p.punched_at, p.created_at`,
      [orgId, person.number],
    );
    return rows;
  });
}

/** Removes the test people, their clock rows and the test login. */
export async function removeTestPeople(): Promise<void> {
  await withDb(async (client) => {
    const { orgId } = await basics(client);
    const ids = await testPersonIds(client, orgId);
    await purgeClockRows(client, orgId, ids);
    // The notices the flows made about the test people (time off asks, called out) or for the test login.
    await client.query(
      `delete from core.notification_items n
        where n.app = 'crew' and n.org_id = $1
          and (n.params->>'name' like '% Clocktest'
               or n.user_id in (select id from core."user" where email = $2)
               or (n.subject like 'time_off:%' and not exists (select 1 from crew.time_off_requests r where r.org_id = n.org_id and 'time_off:' || r.id::text = n.subject)))`,
      [orgId, PHONE_EMAIL],
    );
    if (ids.length > 0) {
      // Anything else that names them (outbox mail, activity) keeps the soft delete instead of failing the run.
      await client
        .query(`delete from crew.people where org_id = $1 and id = any($2::uuid[])`, [orgId, ids])
        .catch(() =>
          client.query(
            `update crew.people set deleted_at = now(), user_id = null where org_id = $1 and id = any($2::uuid[])`,
            [orgId, ids],
          ),
        );
    }
    await client.query(`delete from core."user" where email = $1`, [PHONE_EMAIL]);
  });
}
