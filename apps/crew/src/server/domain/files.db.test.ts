/**
 * Crew files in the shared documents service (migration 0024): what crew_app may touch in
 * core.document_files, the copy of the files that existed, the copy forward of what an earlier
 * release still writes and deletes, and a card stored by the earlier release read by this one.
 * Runs with the database guard on (the plain role crew_app). Skipped with no database.
 */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDocument, readDocument, sha256Hex, storeDocument } from '@kitstak/documents';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { todayInZone, type DomainContext } from './_shared';
import { CARD_FILE, crewFiles, fileOf } from './files';
import { createPerson } from './people';
import { ensureSetup } from './settings';
import { readCard, saveCertification, saveCertType } from './skills';
import { readPersonSkills } from './skills-reads';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const CARDS = { maxBytes: 5_242_880, types: ['image/png'] };
const migration = readFileSync(new URL('../../../drizzle/0024_core_documents.sql', import.meta.url), 'utf8');

describe.skipIf(!ready)('Crew files in core.document_files', { timeout: 120_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let outsider: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('crew-files-core');
    other = await createTestOrg('crew-files-other');
    owner = await org.member('owner', 'Files Owner');
    outsider = await other.member('owner', 'Other Files Owner');
    await ensureSetup(owner.orgId, { timezone: 'America/New_York' });
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  const store = (orgId: string, userId: string, name: string) =>
    withOrg(orgId, () =>
      storeDocument(db, crewFiles(orgId), {
        purpose: CARD_FILE,
        record: fileOf(CARD_FILE, crypto.randomUUID()),
        name,
        bytes: PNG,
        uploadedBy: userId,
        policy: CARDS,
      }),
    );

  it('lets crew_app reach only Crew files of the active organization', async () => {
    const mine = await store(org.orgId, owner.userId, 'mine.png');
    const theirs = await store(other.orgId, outsider.userId, 'theirs.png');
    // A Ledger file in the same organization, written by the owner of the table.
    const [ledger] = await org.query<{ id: string }>(
      `insert into core.document_files(org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256, storage, data)
       values ($1, 'ledger', 'bill', 'bill', 'b-1', 'bill.png', 'image/png', 3, $2, 'db', 'abc'::bytea) returning id`,
      [org.orgId, sha256Hex(new TextEncoder().encode('abc'))],
    );
    const seen = await withOrg(org.orgId, () =>
      db.execute<{ app: string; org_id: string }>(sql`select app, org_id from core.document_files`),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row).toEqual({ app: 'crew', org_id: org.orgId });
    // The service under the guard: another organization's file and another app's file are not there.
    await withOrg(org.orgId, async () => {
      expect(await getDocument(db, crewFiles(org.orgId), mine.id)).not.toBeNull();
      expect(await getDocument(db, crewFiles(org.orgId), theirs.id)).toBeNull();
      expect(await getDocument(db, crewFiles(other.orgId), theirs.id)).toBeNull();
      expect(await getDocument(db, { orgId: org.orgId, app: 'ledger' }, ledger!.id)).toBeNull();
      expect(await readDocument(db, crewFiles(other.orgId), theirs.id, theirs.record!)).toBeNull();
    });
    // Writing a file for another app or another organization is refused by the policy.
    const write = (app: string, orgId: string) =>
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into core.document_files(org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256, storage, data)
              values (${orgId}, ${app}, 'certification', 'certification', 'c-1', 'x.png', 'image/png', 3, ${sha256Hex(new TextEncoder().encode('abc'))}, 'db', 'abc'::bytea)`,
        ),
      );
    await expect(write('ledger', org.orgId)).rejects.toThrow();
    await expect(write('crew', other.orgId)).rejects.toThrow();
    const refused = dbGuardRefusals(true);
    expect(refused).toHaveLength(2);
    expect(refused.join()).toContain('row-level security');
    // Changing or deleting someone else's file touches nothing.
    for (const statement of [
      sql`update core.document_files set name = 'taken.png' where app <> 'crew' or org_id <> ${org.orgId} returning id`,
      sql`delete from core.document_files where app <> 'crew' or org_id <> ${org.orgId} returning id`,
    ])
      expect((await withOrg(org.orgId, () => db.execute(statement))).rows).toEqual([]);
    expect(
      await org.query('select name from core.document_files where id = any($1::uuid[]) order by name', [
        [theirs.id, ledger!.id],
      ]),
    ).toEqual([{ name: 'bill.png' }, { name: 'theirs.png' }]);
  });

  it('has dropped the two foreign keys into crew.attachments and nothing else of the table', async () => {
    expect(
      await org.query(`select conname from pg_constraint where confrelid = 'crew.attachments'::regclass`),
    ).toEqual([]);
    expect(await org.query(`select to_regclass('crew.attachments') is not null as kept`)).toEqual([
      { kept: true },
    ]);
  });

  it('copies forward a file the earlier release writes, and deletes what it deletes', async () => {
    // The earlier release: a row in crew.attachments, written as crew_app in the organization.
    const made = await withOrg(org.orgId, () =>
      db.execute<{ id: string }>(
        sql`insert into crew.attachments(org_id, owner_type, owner_id, name, content_type, size_bytes, storage, data, uploaded_by)
            values (${org.orgId}, 'payroll_export', gen_random_uuid(), ${'week/1\t.csv'}, 'text/csv; charset=utf-8', 3, 'db', 'a,b'::bytea, ${owner.userId})
            returning id`,
      ),
    );
    const id = made.rows[0]!.id;
    const [copy] = await org.query(
      `select app, purpose, owner_type, name, content_type, size_bytes, sha256, uploaded_by,
              owner_id = (select owner_id::text from crew.attachments where id = $1) as same_owner
         from core.document_files where id = $1`,
      [id],
    );
    expect(copy).toEqual({
      app: 'crew',
      purpose: 'payroll_export',
      owner_type: 'payroll_export',
      name: 'week_1_.csv',
      content_type: 'text/csv',
      size_bytes: 3,
      sha256: sha256Hex(new TextEncoder().encode('a,b')),
      uploaded_by: owner.userId,
      same_owner: true,
    });
    await withOrg(org.orgId, () => db.execute(sql`delete from crew.attachments where id = ${id}`));
    expect(await org.query('select 1 from core.document_files where id = $1', [id])).toEqual([]);
  });

  it('copies the files that existed once, keeps their ids, and is safe to run again', async () => {
    const backfill = migration.split('--> statement-breakpoint').at(-1)!;
    expect(backfill).toContain('ON CONFLICT (id) DO NOTHING');
    // A card from before the trigger existed: written with the trigger off, so only the backfill can copy it.
    const person = await createPerson(owner, { firstName: 'Old', lastName: 'Card', number: '8801' });
    const type = await saveCertType(owner, {
      name: 'Forklift',
      code: 'forklift',
      validMonths: 36,
      warnDays: 30,
    });
    const cert = await saveCertification(owner, {
      personId: person.id,
      typeId: type.id,
      earnedOn: todayInZone('America/New_York'),
    });
    const [old] = await org.query<{ id: string }>(
      `with off as (select set_config('session_replication_role', 'replica', true))
       insert into crew.attachments(org_id, owner_type, owner_id, name, content_type, size_bytes, storage, data, uploaded_by)
       select $1, 'certification', $2, 'old card.png', 'image/png', $3, 'db', $4, $5 from off
       returning id`,
      [org.orgId, cert.id, PNG.byteLength, Buffer.from(PNG), owner.userId],
    );
    await org.query('update crew.person_certifications set card_attachment_id = $1 where id = $2', [
      old!.id,
      cert.id,
    ]);
    expect(await org.query('select 1 from core.document_files where id = $1', [old!.id])).toEqual([]);
    // Before the copy the new code finds no file, and says so.
    await expect(readCard(owner, old!.id)).rejects.toSatisfy(
      (error) => isDomainError(error) && error.code === 'NOT_FOUND',
    );
    const total = async () =>
      (
        await org.query<{ n: number }>(
          "select count(*)::int as n from core.document_files where app = 'crew'",
        )
      )[0]!.n;
    const before = await total();
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    await org.query(backfill);
    expect(await total()).toBe(before + 1);
    // The same id, so the card still points at its file, and the bytes pass the checksum on the way out.
    const read = await readCard(owner, old!.id);
    expect(read).toMatchObject({ name: 'old card.png', contentType: 'image/png' });
    expect([...read.bytes]).toEqual([...PNG]);
    expect((await readPersonSkills(owner, person.id)).certs[0]).toMatchObject({ cardName: 'old card.png' });
    // Every file of the old table that has its bytes in the row is in the core table.
    expect(
      await org.query(
        `select a.id from crew.attachments a
          where a.storage = 'db' and a.data is not null
            and not exists (select 1 from core.document_files d where d.id = a.id)`,
      ),
    ).toEqual([]);
  });
});
