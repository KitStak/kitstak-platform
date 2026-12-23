/**
 * Ledger files in the shared documents service (migration 0036): what ledger_app may touch in
 * core.document_files, the copy of the files that existed, the copy forward of what an earlier
 * release still writes, changes and deletes, and the places that read or clear files with the books
 * (the printed logo, the sample data, a workspace's purge).
 * Runs with the database guard on (the plain role ledger_app). Skipped with no database.
 */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getDocument,
  pageDocuments,
  readDocument,
  sha256Hex,
  storeDocument,
  type DocumentOwner,
} from '@kitstak/documents';
import { db } from '@/server/db';
import { dbGuardRefusals, withOrg } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { isDomainError } from '@/server/errors';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  fileCounts,
  listBillFiles,
  listInvoiceFiles,
  readAttachment,
  removeInvoiceFile,
  uploadBillFile,
  uploadInvoiceFile,
} from './attachments';
import { uploadLogo } from './general-settings';
import { readInvoiceDocument } from './invoice-document';
import { filesForEmail } from './invoice-email';
import { purgeLedgerRows } from './purge';
import { clearSample, loadSample } from './sample';
import { ensureLedgerSetup } from './setup';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PHOTOS = { maxBytes: 10_485_760, types: ['image/png'] };
const files = (orgId: string): DocumentOwner => ({ orgId, app: 'ledger' });
const migration = readFileSync(new URL('../../../drizzle/0036_core_documents.sql', import.meta.url), 'utf8');
const notFound = (error: unknown) => isDomainError(error) && error.code === 'NOT_FOUND';

describe.skipIf(!ready)('Ledger files in core.document_files', { timeout: 120_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let outsider: DomainContext;

  beforeAll(async () => {
    org = await createTestOrg('ledger-files-core');
    other = await createTestOrg('ledger-files-other');
    owner = await org.member('owner', 'Files Owner');
    outsider = await other.member('owner', 'Other Files Owner');
    await ensureLedgerSetup(org.orgId);
    await ensureLedgerSetup(other.orgId);
  }, 180_000);

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  const store = (orgId: string, userId: string, name: string) =>
    withOrg(orgId, () =>
      storeDocument(db, files(orgId), {
        purpose: 'bill',
        record: { ownerType: 'bill', ownerId: crypto.randomUUID() },
        name,
        bytes: PNG,
        uploadedBy: userId,
        policy: PHOTOS,
      }),
    );
  /** What the earlier release does when a file is sent: a row in ledger.attachments, as ledger_app. */
  const oldWrite = async (type: string, entityId: string | null, name: string, send = false) =>
    (
      await withOrg(org.orgId, () =>
        db.execute<{ id: string }>(
          sql`insert into ledger.attachments(org_id, entity_type, entity_id, name, content_type, size_bytes, storage, data, uploaded_by, send_with_email)
              values (${org.orgId}, ${type}, ${entityId}, ${name}, 'image/png', ${PNG.byteLength}, 'db', ${Buffer.from(PNG)}, ${owner.userId}, ${send})
              returning id`,
        ),
      )
    ).rows[0]!.id;
  const copyOf = async (id: string) =>
    (
      await org.query(
        'select app, purpose, owner_type, owner_id, links, name, sha256, uploaded_by from core.document_files where id = $1',
        [id],
      )
    )[0];

  it('lets ledger_app reach only Ledger files of the active organization', async () => {
    const mine = await store(org.orgId, owner.userId, 'mine.png');
    const theirs = await store(other.orgId, outsider.userId, 'theirs.png');
    // A Crew file in the same organization, written by the owner of the table.
    const [crew] = await org.query<{ id: string }>(
      `insert into core.document_files(org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256, storage, data)
       values ($1, 'crew', 'certification', 'certification', 'c-1', 'card.png', 'image/png', 3, $2, 'db', 'abc'::bytea) returning id`,
      [org.orgId, sha256Hex(new TextEncoder().encode('abc'))],
    );
    const seen = await withOrg(org.orgId, () =>
      db.execute<{ app: string; org_id: string }>(sql`select app, org_id from core.document_files`),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
    for (const row of seen.rows) expect(row).toEqual({ app: 'ledger', org_id: org.orgId });
    // The service under the guard: another organization's file and another app's file are not there.
    await withOrg(org.orgId, async () => {
      expect(await getDocument(db, files(org.orgId), mine.id)).not.toBeNull();
      expect(await getDocument(db, files(org.orgId), theirs.id)).toBeNull();
      expect(await getDocument(db, files(other.orgId), theirs.id)).toBeNull();
      expect(await getDocument(db, { orgId: org.orgId, app: 'crew' }, crew!.id)).toBeNull();
      expect(await readDocument(db, files(other.orgId), theirs.id, theirs.record!)).toBeNull();
    });
    // Writing a file for another app or another organization is refused by the policy.
    const write = (app: string, orgId: string) =>
      withOrg(org.orgId, () =>
        db.execute(
          sql`insert into core.document_files(org_id, app, purpose, owner_type, owner_id, name, content_type, size_bytes, sha256, storage, data)
              values (${orgId}, ${app}, 'bill', 'bill', 'b-1', 'x.png', 'image/png', 3, ${sha256Hex(new TextEncoder().encode('abc'))}, 'db', 'abc'::bytea)`,
        ),
      );
    await expect(write('crew', org.orgId)).rejects.toThrow();
    await expect(write('ledger', other.orgId)).rejects.toThrow();
    const refused = dbGuardRefusals(true);
    expect(refused).toHaveLength(2);
    expect(refused.join()).toContain('row-level security');
    // Changing or deleting someone else's file touches nothing.
    for (const statement of [
      sql`update core.document_files set name = 'taken.png' where app <> 'ledger' or org_id <> ${org.orgId} returning id`,
      sql`delete from core.document_files where app <> 'ledger' or org_id <> ${org.orgId} returning id`,
    ])
      expect((await withOrg(org.orgId, () => db.execute(statement))).rows).toEqual([]);
    expect(
      await org.query('select name from core.document_files where id = any($1::uuid[]) order by name', [
        [theirs.id, crew!.id],
      ]),
    ).toEqual([{ name: 'card.png' }, { name: 'theirs.png' }]);
  });

  it('has dropped the foreign key into ledger.attachments and nothing else of the table', async () => {
    expect(
      await org.query(`select conname from pg_constraint where confrelid = 'ledger.attachments'::regclass`),
    ).toEqual([]);
    expect(await org.query(`select to_regclass('ledger.attachments') is not null as kept`)).toEqual([
      { kept: true },
    ]);
  });

  it('copies forward what the earlier release writes, changes and deletes', async () => {
    const waiting = await oldWrite('bill', null, 'scan/1\t.png');
    expect(await copyOf(waiting)).toEqual({
      app: 'ledger',
      purpose: 'bill',
      owner_type: null,
      owner_id: null,
      links: {},
      name: 'scan_1_.png',
      sha256: sha256Hex(PNG),
      uploaded_by: owner.userId,
    });
    // The earlier release saves the bill and points the waiting file at it.
    const billId = crypto.randomUUID();
    await withOrg(org.orgId, () =>
      db.execute(sql`update ledger.attachments set entity_id = ${billId}::uuid where id = ${waiting}`),
    );
    expect(await copyOf(waiting)).toMatchObject({ owner_type: 'bill', owner_id: billId });
    expect((await withOrg(org.orgId, () => fileCounts(db, org.orgId, 'bill', [billId]))).get(billId)).toBe(1);

    // "Send with the email" ticked and cleared there reads the same here.
    const invoiceId = crypto.randomUUID();
    const drawing = await oldWrite('invoice', invoiceId, 'drawing.png', true);
    expect((await filesForEmail(owner, invoiceId)).map((file) => file.name)).toEqual(['drawing.png']);
    await withOrg(org.orgId, () =>
      db.execute(sql`update ledger.attachments set send_with_email = false where id = ${drawing}`),
    );
    expect(await filesForEmail(owner, invoiceId)).toEqual([]);
    expect((await listInvoiceFiles(owner, invoiceId)).map((file) => file.sendWithEmail)).toEqual([false]);

    // A file the new code removed is not brought back by a late change of the earlier release.
    await removeInvoiceFile(owner, drawing);
    await withOrg(org.orgId, () =>
      db.execute(sql`update ledger.attachments set send_with_email = true where id = ${drawing}`),
    );
    expect(await copyOf(drawing)).toBeUndefined();

    await withOrg(org.orgId, () => db.execute(sql`delete from ledger.attachments where id = ${waiting}`));
    expect(await copyOf(waiting)).toBeUndefined();
  });

  it('copies the files that existed once, keeps their ids, and is safe to run again', async () => {
    const backfill = migration.split('--> statement-breakpoint').at(-1)!;
    expect(backfill).toContain('ON CONFLICT (id) DO NOTHING');
    // Files from before the trigger existed: written with the trigger off, so only the backfill can copy them.
    const before = async (type: string, entityId: string | null, name: string, send: boolean) =>
      (
        await org.query<{ id: string }>(
          `with off as (select set_config('session_replication_role', 'replica', true))
           insert into ledger.attachments(org_id, entity_type, entity_id, name, content_type, size_bytes, storage, data, uploaded_by, send_with_email)
           select $1, $2, $3, $4, 'image/png', $5, 'db', $6, $7, $8 from off returning id`,
          [org.orgId, type, entityId, name, PNG.byteLength, Buffer.from(PNG), owner.userId, send],
        )
      )[0]!.id;
    const estimateId = crypto.randomUUID();
    const logo = await before('settings', null, 'old logo.png', false);
    const kept = await before('estimate', estimateId, 'site.png', true);
    await org.query('update ledger.settings set logo_attachment_id = $1 where org_id = $2', [
      logo,
      org.orgId,
    ]);
    expect(await copyOf(logo)).toBeUndefined();
    await expect(readAttachment(owner, logo)).rejects.toSatisfy(notFound);

    const total = async () =>
      (
        await org.query<{ n: number }>(
          "select count(*)::int as n from core.document_files where app = 'ledger' and org_id = $1",
          [org.orgId],
        )
      )[0]!.n;
    const start = await total();
    // The earlier test left one old row whose copy the new code removed; only a first run may copy it.
    await org.query(
      `with off as (select set_config('session_replication_role', 'replica', true))
       delete from ledger.attachments a using off where a.org_id = $1 and a.name = 'drawing.png'`,
      [org.orgId],
    );
    await org.query(backfill);
    expect(await total()).toBe(start + 2);
    await org.query(backfill);
    expect(await total()).toBe(start + 2);

    // The same ids: settings still point at the logo, and the estimate file is ticked as it was.
    expect([...(await readAttachment(owner, logo)).bytes]).toEqual([...PNG]);
    expect(await copyOf(logo)).toMatchObject({ owner_type: 'settings', owner_id: org.orgId });
    expect((await filesForEmail(owner, estimateId, 'estimate')).map((file) => file.name)).toEqual([
      'site.png',
    ]);
    expect(await copyOf(kept)).toMatchObject({ links: { send: 'yes' } });
    // Replacing the old logo removes it.
    await uploadLogo(owner, { name: 'new.png', contentType: 'image/png', bytes: PNG });
    await expect(readAttachment(owner, logo)).rejects.toSatisfy(notFound);
  });

  it('files a record under the same id however the caller wrote it', async () => {
    const billId = 'abcdef00-0000-4000-8000-00000000abcd';
    const id = await oldWrite('bill', billId, 'kept.png');
    expect((await listBillFiles(owner, billId.toUpperCase())).map((file) => file.id)).toEqual([id]);
    await loadSample(owner);
    const [real] = await org.query<{ id: string }>(
      'select id from ledger.invoices where org_id = $1 and is_sample limit 1',
      [org.orgId],
    );
    const sent = await uploadInvoiceFile(owner, {
      invoiceId: real!.id.toUpperCase(),
      name: 'upper.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    expect((await listInvoiceFiles(owner, real!.id)).map((file) => file.id)).toEqual([sent.id]);
    expect(await copyOf(sent.id)).toMatchObject({ owner_id: real!.id });
    await clearSample(owner);
    expect(await copyOf(sent.id)).toBeUndefined();
  });

  it('prints the logo, clears the files of sample documents, and purges a workspace', async () => {
    const theirs = await uploadLogo(outsider, { name: 'theirs.png', contentType: 'image/png', bytes: PNG });
    await uploadLogo(owner, { name: 'mine.png', contentType: 'image/png', bytes: PNG });
    await loadSample(owner);
    const [invoice] = await org.query<{ id: string }>(
      'select id from ledger.invoices where org_id = $1 and is_sample limit 1',
      [org.orgId],
    );
    expect((await readInvoiceDocument(owner, invoice!.id)).shop.logo).toEqual({
      contentType: 'image/png',
      data: PNG,
    });
    const onSample = await uploadInvoiceFile(owner, {
      invoiceId: invoice!.id,
      name: 'sample.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    const waiting = await uploadBillFile(owner, {
      billId: null,
      name: 'mine.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    await clearSample(owner);
    await expect(readAttachment(owner, onSample.id)).rejects.toSatisfy(notFound);
    expect((await readAttachment(owner, waiting.id)).name).toBe('mine.png');

    await withOrg(org.orgId, () => db.transaction((tx) => purgeLedgerRows(tx, org.orgId)));
    expect(await withOrg(org.orgId, () => pageDocuments(db, files(org.orgId), { limit: 100 }))).toEqual([]);
    expect((await readAttachment(outsider, theirs.url.split('/').at(-1)!)).contentType).toBe('image/png');
  });
});
