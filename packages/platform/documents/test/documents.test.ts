import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MODULES } from '@kitstak/entitlements/modules';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  DOCUMENT_APPS,
  DocumentInputError,
  DocumentRefusedError,
  MAX_DOCUMENT_BYTES,
  UNKNOWN_TYPE,
  attachDocument,
  detectContentType,
  downloadHeaders,
  getDocument,
  copyDocuments,
  countDocuments,
  getDocuments,
  labelDocument,
  listDocuments,
  pageDocuments,
  purgeRecordDocuments,
  removeAppDocuments,
  purgeDocuments,
  purgeLinkedDocuments,
  readDocument,
  removeDocuments,
  restoreDocuments,
  safeFileName,
  sha256Hex,
  storeDocument,
  sweepDocuments,
  type DocumentExecutor,
  type DocumentPolicy,
} from '../src';

vi.setConfig({ testTimeout: 60_000 });

const migration = readFileSync(new URL('../../../db/drizzle/0067_documents.sql', import.meta.url), 'utf8');

const text = (value: string) => new TextEncoder().encode(value);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PDF = text('%PDF-1.7\n1 0 obj\n');
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0]);
const HEIC = new Uint8Array([0, 0, 0, 24, ...text('ftypheic'), 0, 0, 0, 0]);
const WEBP = new Uint8Array([...text('RIFF'), 4, 0, 0, 0, ...text('WEBP')]);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const CARDS: DocumentPolicy = { maxBytes: 5_242_880, types: ['image/png', 'image/jpeg', 'application/pdf'] };

describe('the document contract', () => {
  it('names exactly the licensable apps, in code and in the table', () => {
    expect([...DOCUMENT_APPS]).toEqual([...MODULES]);
    const list = /app text NOT NULL CHECK \(app IN \(([^)]+)\)\)/.exec(migration)?.[1];
    expect(list?.split(',').map((name) => name.trim().replaceAll("'", ''))).toEqual([...MODULES]);
  });

  it('keeps the table closed: row level security on, nothing for PUBLIC, no policy that lets a role in', () => {
    expect(migration).toContain('ALTER TABLE core.document_files ENABLE ROW LEVEL SECURITY');
    expect(migration).toContain('REVOKE ALL ON core.document_files FROM PUBLIC');
    const policies = migration.match(/CREATE POLICY [^;]+;/g) ?? [];
    expect(policies).toHaveLength(1);
    expect(policies[0]).toContain('document_files_org ON core.document_files AS RESTRICTIVE');
    expect(migration).not.toMatch(/GRANT /);
  });

  it('has the same size limit in code and in the table', () => {
    expect(migration).toContain(`size_bytes BETWEEN 0 AND ${MAX_DOCUMENT_BYTES})`);
  });

  it('says what a file is from its bytes, whatever the sender calls it', () => {
    expect(detectContentType(PNG, 'application/pdf')).toBe('image/png');
    expect(detectContentType(JPEG)).toBe('image/jpeg');
    expect(detectContentType(text('GIF89a...'))).toBe('image/gif');
    expect(detectContentType(WEBP, 'image/png')).toBe('image/webp');
    expect(detectContentType(HEIC, 'image/jpeg')).toBe('image/heic');
    expect(detectContentType(PDF, 'image/png')).toBe('application/pdf');
    // A zip based file: the sender picks among zip types only.
    expect(detectContentType(ZIP, DOCX)).toBe(DOCX);
    expect(detectContentType(ZIP, 'image/png')).toBe('application/zip');
    expect(detectContentType(ZIP, 'text/html')).toBe('application/zip');
    // Text: the sender picks among plain text kinds only. Nothing a browser would run.
    expect(detectContentType(text('a,b\n1,2\n'), 'text/csv; charset=utf-8')).toBe('text/csv');
    expect(detectContentType(text('{"a":1}'), 'application/json')).toBe('application/json');
    for (const active of ['text/html', 'image/svg+xml', 'application/javascript', 'application/xhtml+xml'])
      expect(detectContentType(text('<svg onload="x()"></svg>'), active)).toBe('text/plain');
    // Pictures, video and sound people attach to work.
    const box = (brand: string) => new Uint8Array([0, 0, 0, 24, ...text(`ftyp${brand}`), 0, 0, 0, 0]);
    expect(detectContentType(box('avif'))).toBe('image/avif');
    expect(detectContentType(box('isom'), 'text/html')).toBe('video/mp4');
    expect(detectContentType(box('qt  '))).toBe('video/quicktime');
    expect(detectContentType(box('M4A '))).toBe('audio/mp4');
    expect(detectContentType(box('nope'), 'video/mp4')).toBeNull();
    const ebml = [0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0x42, 0x82, 0x84];
    expect(detectContentType(new Uint8Array([...ebml, ...text('webm'), 0]))).toBe('video/webm');
    expect(detectContentType(new Uint8Array([...ebml, ...text('matroska'), 0]))).toBeNull();
    expect(detectContentType(new Uint8Array([...text('RIFF'), 0, 0, 0, 0, ...text('WAVE')]))).toBe(
      'audio/wav',
    );
    expect(detectContentType(new Uint8Array([...text('ID3'), 4, 0]))).toBe('audio/mpeg');
    // An MP3 with no tag needs the sender's word as well as its first bytes.
    expect(detectContentType(new Uint8Array([0xff, 0xfb, 0x90, 0]), 'audio/mpeg')).toBe('audio/mpeg');
    expect(detectContentType(new Uint8Array([0xff, 0xfb, 0x90, 0]))).toBeNull();
    // Unknown bytes are nothing, whatever they are called.
    expect(detectContentType(new Uint8Array([0, 1, 2, 3, 0xff]), 'image/png')).toBeNull();
    expect(detectContentType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'application/pdf')).toBeNull();
    expect(detectContentType(new Uint8Array(), 'image/png')).toBeNull();
  });

  it('makes a file name safe to store and to send back', () => {
    expect(safeFileName('card.pdf')).toBe('card.pdf');
    expect(safeFileName('C:\\Users\\ann\\card.pdf')).toBe('card.pdf');
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('a\r\nSet-Cookie: x=1.png')).toBe('aSet-Cookie_ x=1.png');
    expect(safeFileName('bad<>:"|?*name.png')).toBe('bad_______name.png');
    expect(safeFileName('.htaccess')).toBe('htaccess');
    // A right to left override would make this read as "photo.gpj.exe" backwards.
    expect(safeFileName('photo\u202egpj.exe')).toBe('photogpj.exe');
    expect(safeFileName('  résumé.pdf  ')).toBe('résumé.pdf');
    expect(safeFileName('x'.repeat(400))).toHaveLength(200);
    // Never half an emoji where a long name is cut (F-174).
    expect(safeFileName(`${'x'.repeat(199)}\u{1F600}.pdf`)).toBe('x'.repeat(199));
    for (const empty of ['', '   ', '...', '/', '\u0000\u0007']) expect(safeFileName(empty)).toBeNull();
  });

  it('sends every download so that it can run nothing and is never cached for someone else', () => {
    const pdf = { name: 'Q3 "final" résumé.pdf', contentType: 'application/pdf', sizeBytes: 12 };
    const download = downloadHeaders(pdf);
    expect(download).toMatchObject({
      'Content-Type': 'application/octet-stream',
      'Content-Length': '12',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
    expect(download['Content-Disposition']).toBe(
      `attachment; filename="Q3 _final_ r_sum_.pdf"; filename*=UTF-8''Q3%20%22final%22%20r%C3%A9sum%C3%A9.pdf`,
    );
    const inline = downloadHeaders(pdf, { inline: true });
    expect(inline['Content-Type']).toBe('application/pdf');
    expect(inline['Content-Disposition']).toMatch(/^inline; /);
    expect(inline['Content-Security-Policy']).toBe("default-src 'none'; sandbox");
    // Asking to show a type a browser could run does not make it shown.
    for (const contentType of [
      'text/plain',
      'text/csv',
      'application/zip',
      'image/heic',
      DOCX,
      UNKNOWN_TYPE,
    ]) {
      const headers = downloadHeaders({ name: 'x', contentType, sizeBytes: 1 }, { inline: true });
      expect(headers['Content-Type']).toBe('application/octet-stream');
      expect(headers['Content-Disposition']).toMatch(/^attachment; /);
    }
    for (const value of Object.values(downloadHeaders({ ...pdf, name: "a'(b)*.pdf" })))
      expect(value).not.toMatch(/[\r\n]/);
    expect(downloadHeaders({ ...pdf, name: "a'(b)*.pdf" })['Content-Disposition']).toContain(
      "filename*=UTF-8''a%27%28b%29%2A.pdf",
    );
  });

  it('refuses a scope or an input it would never store, before any statement runs', async () => {
    const db: DocumentExecutor = {
      execute: () => {
        throw new Error('a statement ran');
      },
    };
    const org = randomUUID();
    const user = randomUUID();
    const good = { orgId: org, app: 'crew' as const };
    const input = { purpose: 'certification', name: 'card.png', bytes: PNG, uploadedBy: user, policy: CARDS };
    const bad: Promise<unknown>[] = [
      storeDocument(db, { orgId: 'not-a-uuid', app: 'crew' }, input),
      storeDocument(db, { orgId: org, app: 'portal' as never }, input),
      storeDocument(db, good, { ...input, purpose: 'Card; drop' }),
      storeDocument(db, good, { ...input, record: { ownerType: 'Cert', ownerId: '1' } }),
      storeDocument(db, good, { ...input, record: { ownerType: 'cert', ownerId: '' } }),
      storeDocument(db, good, { ...input, record: { ownerType: 'cert', ownerId: 'a\nb' } }),
      storeDocument(db, good, { ...input, uploadedBy: null }),
      storeDocument(db, good, { ...input, uploadedBy: 'me' }),
      storeDocument(db, good, { ...input, links: { 'bad key': '1' } }),
      storeDocument(db, good, {
        ...input,
        policy: { maxBytes: MAX_DOCUMENT_BYTES + 1, types: ['image/png'] },
      }),
      storeDocument(db, good, { ...input, policy: { maxBytes: 10, types: [] } }),
      attachDocument(db, good, 'x', {
        ownerType: 'cert',
        ownerId: '1',
        purpose: 'certification',
        uploadedBy: user,
      }),
      listDocuments(db, good, { ownerType: 'cert', ownerId: '' }),
      readDocument(db, good, randomUUID(), { pendingFor: 'me' }),
      removeDocuments(db, good, { ownerType: 'cert', ownerId: '1' }, ['x']),
      purgeDocuments(db, good, { ownerType: 'cert', ownerId: '1' }, Array(1001).fill(randomUUID())),
      purgeLinkedDocuments(db, good, 'a b', ['1']),
      sweepDocuments(db, good, { deletedDays: 0, pendingDays: 7 }),
    ];
    for (const call of bad) await expect(call).rejects.toBeInstanceOf(DocumentInputError);
    // A file the policy does not accept is refused with a reason, also before any statement.
    const refused = async (change: object) =>
      storeDocument(db, good, { ...input, ...change }).then(
        () => 'stored',
        (error: unknown) => (error instanceof DocumentRefusedError ? error.reason : String(error)),
      );
    expect(await refused({ bytes: new Uint8Array() })).toBe('empty');
    expect(await refused({ bytes: PNG, policy: { ...CARDS, maxBytes: 5 } })).toBe('too_large');
    expect(await refused({ name: '///' })).toBe('name');
    expect(await refused({ bytes: new Uint8Array([0, 1, 2, 3]) })).toBe('type_unknown');
    expect(await refused({ bytes: ZIP, declaredType: 'image/png' })).toBe('type_not_allowed');
    expect(await refused({ bytes: text('<script>x</script>'), declaredType: 'image/png' })).toBe(
      'type_not_allowed',
    );
    // An id that is not a uuid finds nothing and runs nothing.
    expect(await getDocument(db, good, "1' or '1'='1")).toBeNull();
    expect(await readDocument(db, good, 'nope', { ownerType: 'cert', ownerId: '1' })).toBeNull();
  });
});

const withDb = !!process.env.DATABASE_URL || !!process.env.REQUIRE_DB || !!process.env.CI;

describe.skipIf(!withDb)('core.document_files', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const db = drizzle(pool);
  afterAll(() => pool.end());

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  class Rollback extends Error {}
  /** Two organizations and two people, rolled back when the test ends. */
  async function world(
    run: (tx: Tx, ids: { orgA: string; orgB: string; ann: string; bob: string }) => Promise<void>,
  ): Promise<void> {
    const ids = { orgA: randomUUID(), orgB: randomUUID(), ann: randomUUID(), bob: randomUUID() };
    await db
      .transaction(async (tx) => {
        for (const org of [ids.orgA, ids.orgB])
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Files',${org},now())`,
          );
        for (const user of [ids.ann, ids.bob])
          await tx.execute(
            sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at) values(${user},'Person',${user + '@example.test'},true,now(),now())`,
          );
        await run(tx, ids);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  }
  const count = async (tx: Tx, where = sql`true`) =>
    Number(
      (
        await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from core.document_files where ${where}`,
        )
      ).rows[0]!.n,
    );

  it('keeps bytes it does not know only for a policy that says so, as a download', () =>
    world(async (tx, { orgA, ann }) => {
      const projects = { orgId: orgA, app: 'projects' as const };
      const task = { ownerType: 'task', ownerId: randomUUID() };
      const bytes = new Uint8Array([0, 1, 2, 3, 0xff]);
      const drawing = { purpose: 'attachment', record: task, name: 'part.dwg', bytes, uploadedBy: ann };
      const stored = await storeDocument(tx, projects, {
        ...drawing,
        declaredType: 'text/html',
        policy: { maxBytes: 100, types: [UNKNOWN_TYPE] },
      });
      expect(stored.contentType).toBe(UNKNOWN_TYPE);
      expect(downloadHeaders(stored, { inline: true })['Content-Disposition']).toMatch(/^attachment; /);
      expect(Buffer.from((await readDocument(tx, projects, stored.id, task))!.bytes)).toEqual(
        Buffer.from(bytes),
      );
      await expect(
        storeDocument(tx, projects, { ...drawing, policy: { maxBytes: 100, types: ['image/png'] } }),
      ).rejects.toMatchObject({ reason: 'type_unknown' });
    }));

  it('stores a file with what its bytes are, a safe name and a checksum, and reads the same bytes back', () =>
    world(async (tx, { orgA, ann }) => {
      const crew = { orgId: orgA, app: 'crew' as const };
      const cert = { ownerType: 'certification', ownerId: randomUUID() };
      const stored = await storeDocument(tx, crew, {
        purpose: 'certification',
        record: cert,
        links: { personId: 'p-1' },
        name: '..\\cards\\Forklift "2027".PNG',
        bytes: PNG,
        declaredType: 'application/pdf',
        uploadedBy: ann,
        policy: CARDS,
      });
      expect(stored).toMatchObject({
        purpose: 'certification',
        record: cert,
        links: { personId: 'p-1' },
        name: 'Forklift _2027_.PNG',
        contentType: 'image/png',
        sizeBytes: PNG.byteLength,
        sha256: sha256Hex(PNG),
        uploadedBy: ann,
        deletedAt: null,
      });
      expect(await getDocument(tx, crew, stored.id)).toEqual(stored);
      expect(await listDocuments(tx, crew, cert)).toEqual([stored]);
      expect(await listDocuments(tx, crew, { ...cert, purpose: 'punch_photo' })).toEqual([]);
      const read = await readDocument(tx, crew, stored.id, cert);
      expect(read && [...read.bytes]).toEqual([...PNG]);
      expect(read).toMatchObject({ id: stored.id, contentType: 'image/png' });
      // A list never carries bytes.
      expect(Object.keys(stored)).not.toContain('bytes');
    }));

  it('never reaches another organization or another app, by id or by record', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      const cert = { ownerType: 'certification', ownerId: 'same-id' };
      const input = {
        purpose: 'certification',
        record: cert,
        name: 'a.png',
        bytes: PNG,
        uploadedBy: ann,
        policy: CARDS,
      };
      const mine = await storeDocument(tx, { orgId: orgA, app: 'crew' }, input);
      const others = [
        { orgId: orgB, app: 'crew' as const },
        { orgId: orgA, app: 'ledger' as const },
      ];
      for (const other of others) {
        expect(await getDocument(tx, other, mine.id)).toBeNull();
        expect(await readDocument(tx, other, mine.id, cert)).toBeNull();
        expect(await listDocuments(tx, other, cert)).toEqual([]);
        expect(await removeDocuments(tx, other, cert, [mine.id])).toBe(0);
        expect(await purgeDocuments(tx, other, cert)).toBe(0);
        expect(await purgeDocuments(tx, other, cert, [mine.id])).toBe(0);
        expect(await purgeLinkedDocuments(tx, other, 'personId', ['p-1'])).toBe(0);
        expect(await sweepDocuments(tx, other, { deletedDays: 1, pendingDays: 1 })).toBe(0);
        expect(
          await attachDocument(tx, other, mine.id, { ...cert, purpose: 'certification', uploadedBy: ann }),
        ).toBe(false);
      }
      expect(await readDocument(tx, { orgId: orgA, app: 'crew' }, mine.id, cert)).not.toBeNull();
    }));

  it('counts, labels, copies and clears the files of records, inside one app and organization', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      const ledger = { orgId: orgA, app: 'ledger' as const };
      const invoice = { ownerType: 'invoice', ownerId: randomUUID() };
      const estimate = { ownerType: 'estimate', ownerId: randomUUID() };
      const bill = { ownerType: 'bill', ownerId: randomUUID() };
      const make = (scope: { orgId: string; app: 'ledger' | 'crew' }, rec: typeof bill, name: string) =>
        storeDocument(tx, scope, {
          purpose: rec.ownerType,
          record: rec,
          name,
          bytes: PNG,
          uploadedBy: ann,
          policy: CARDS,
        });
      const drawing = await make(ledger, estimate, 'drawing.png');
      const photo = await make(ledger, estimate, 'photo.png');
      const away = await make(ledger, estimate, 'away.png');
      await removeDocuments(tx, ledger, estimate, [away.id]);
      const scan = await make(ledger, bill, 'scan.png');
      // The same record ids under another app and another organization.
      await make({ orgId: orgA, app: 'crew' }, bill, 'crew.png');
      await make({ orgId: orgB, app: 'ledger' }, bill, 'other-org.png');

      const counts = await countDocuments(tx, ledger, 'estimate', [estimate.ownerId, bill.ownerId]);
      expect([...counts]).toEqual([[estimate.ownerId, 2]]);
      expect([...(await countDocuments(tx, ledger, 'bill', [bill.ownerId]))]).toEqual([[bill.ownerId, 1]]);
      expect((await countDocuments(tx, ledger, 'bill', [])).size).toBe(0);
      await expect(countDocuments(tx, ledger, "bill'", [bill.ownerId])).rejects.toBeInstanceOf(
        DocumentInputError,
      );

      // A label is merged in, only on a live file of the record that was named.
      expect((await labelDocument(tx, ledger, estimate, photo.id, { send: 'no' }))?.links).toEqual({
        send: 'no',
      });
      expect(await labelDocument(tx, ledger, bill, photo.id, { send: 'yes' })).toBeNull();
      expect(await labelDocument(tx, ledger, estimate, away.id, { send: 'yes' })).toBeNull();
      expect(
        await labelDocument(tx, { orgId: orgB, app: 'ledger' }, estimate, photo.id, { send: 'yes' }),
      ).toBeNull();
      await expect(labelDocument(tx, ledger, estimate, photo.id, { 'x y': '1' })).rejects.toBeInstanceOf(
        DocumentInputError,
      );

      // A copy is a new file on the other record, with the bytes, the name and the labels, in order.
      expect(await copyDocuments(tx, ledger, estimate, { ...invoice, purpose: 'invoice' })).toBe(2);
      const copies = await listDocuments(tx, ledger, invoice);
      expect(copies.map((file) => [file.name, file.purpose, file.links])).toEqual([
        ['drawing.png', 'invoice', {}],
        ['photo.png', 'invoice', { send: 'no' }],
      ]);
      expect(copies.map((file) => file.id)).not.toContain(drawing.id);
      const read = await readDocument(tx, ledger, copies[0]!.id, invoice);
      expect([...read!.bytes]).toEqual([...PNG]);
      expect((await listDocuments(tx, ledger, estimate)).length).toBe(2);
      expect(
        await copyDocuments(tx, { orgId: orgB, app: 'ledger' }, estimate, { ...invoice, purpose: 'invoice' }),
      ).toBe(0);

      // Clearing records takes only this app's files of this organization.
      expect(await purgeRecordDocuments(tx, ledger, ['bill'], [estimate.ownerId, bill.ownerId])).toBe(1);
      expect(await getDocument(tx, ledger, scan.id)).toBeNull();
      expect(await purgeRecordDocuments(tx, ledger, [], [bill.ownerId])).toBe(0);
      const left = async (scope: { orgId: string; app: 'ledger' | 'crew' }) =>
        (await pageDocuments(tx, scope, { limit: 100 })).length;
      expect(await left({ orgId: orgA, app: 'crew' })).toBe(1);
      expect(await left({ orgId: orgB, app: 'ledger' })).toBe(1);
      // Every file of the app in the organization, put away ones too.
      expect(await removeAppDocuments(tx, ledger)).toBe(5);
      expect(await left(ledger)).toBe(0);
      expect(await left({ orgId: orgA, app: 'crew' })).toBe(1);
      expect(await left({ orgId: orgB, app: 'ledger' })).toBe(1);
    }));

  it('lists details by id and by page for one app in one organization, and nothing put away', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      const crew = { orgId: orgA, app: 'crew' as const };
      const make = (scope: typeof crew | { orgId: string; app: 'ledger' }, purpose: string, name: string) =>
        storeDocument(tx, scope, {
          purpose,
          record: { ownerType: purpose, ownerId: randomUUID() },
          name,
          bytes: PNG,
          uploadedBy: ann,
          policy: CARDS,
        });
      const card = await make(crew, 'certification', 'card.png');
      const photo = await make(crew, 'punch_photo', 'photo.png');
      const away = await make(crew, 'certification', 'away.png');
      const elsewhere = await make({ orgId: orgB, app: 'crew' }, 'certification', 'other-org.png');
      const otherApp = await make({ orgId: orgA, app: 'ledger' }, 'bill', 'bill.png');
      await removeDocuments(tx, crew, away.record!, [away.id]);

      const all = [card.id, photo.id, away.id, elsewhere.id, otherApp.id];
      const byId = await getDocuments(tx, crew, all);
      expect(byId.map((file) => file.name).sort()).toEqual(['card.png', 'photo.png']);
      expect(Object.keys(byId[0]!)).not.toContain('bytes');
      expect(await getDocuments(tx, crew, [])).toEqual([]);
      expect(await getDocuments(tx, { orgId: orgB, app: 'crew' }, [card.id])).toEqual([]);
      await expect(getDocuments(tx, crew, ['not-an-id'])).rejects.toBeInstanceOf(DocumentInputError);

      const mine = [card.id, photo.id].sort();
      const first = await pageDocuments(tx, crew, { limit: 1 });
      expect(first.map((file) => file.id)).toEqual([mine[0]]);
      const second = await pageDocuments(tx, crew, { limit: 1, afterId: first[0]!.id });
      expect(second.map((file) => file.id)).toEqual([mine[1]]);
      expect(await pageDocuments(tx, crew, { limit: 1, afterId: second[0]!.id })).toEqual([]);
      expect(
        (await pageDocuments(tx, crew, { limit: 10, withoutPurposes: ['punch_photo'] })).map(
          (file) => file.id,
        ),
      ).toEqual([card.id]);
      for (const limit of [0, 1001, 1.5])
        await expect(pageDocuments(tx, crew, { limit })).rejects.toBeInstanceOf(DocumentInputError);
      await expect(pageDocuments(tx, crew, { limit: 5, afterId: 'x' })).rejects.toBeInstanceOf(
        DocumentInputError,
      );
      await expect(
        pageDocuments(tx, crew, { limit: 5, withoutPurposes: ["x'; drop"] }),
      ).rejects.toBeInstanceOf(DocumentInputError);
    }));

  it('returns the bytes only for the record the caller checked', () =>
    world(async (tx, { orgA, ann, bob }) => {
      const ledger = { orgId: orgA, app: 'ledger' as const };
      const policy: DocumentPolicy = { maxBytes: 10_485_760, types: ['application/pdf'] };
      const billA = { ownerType: 'bill', ownerId: randomUUID() };
      const billB = { ownerType: 'bill', ownerId: randomUUID() };
      const file = await storeDocument(tx, ledger, {
        purpose: 'bill',
        record: billA,
        name: 'a.pdf',
        bytes: PDF,
        uploadedBy: ann,
        policy,
      });
      // The caller authorized bill B, or an expense with bill A's id, or "my own upload": no bytes.
      expect(await readDocument(tx, ledger, file.id, billB)).toBeNull();
      expect(
        await readDocument(tx, ledger, file.id, { ownerType: 'expense', ownerId: billA.ownerId }),
      ).toBeNull();
      expect(await readDocument(tx, ledger, file.id, { pendingFor: ann })).toBeNull();
      expect(await removeDocuments(tx, ledger, billB, [file.id])).toBe(0);
      expect(await purgeDocuments(tx, ledger, billB, [file.id])).toBe(0);
      expect(await readDocument(tx, ledger, file.id, billA)).not.toBeNull();

      // Uploaded before the bill is saved: only the uploader, and only they can attach it, once.
      const waiting = await storeDocument(tx, ledger, {
        purpose: 'bill',
        name: 'b.pdf',
        bytes: PDF,
        uploadedBy: ann,
        policy,
      });
      expect(waiting.record).toBeNull();
      expect(await readDocument(tx, ledger, waiting.id, { pendingFor: bob })).toBeNull();
      expect(await readDocument(tx, ledger, waiting.id, billA)).toBeNull();
      expect(await readDocument(tx, ledger, waiting.id, { pendingFor: ann })).not.toBeNull();
      expect(
        await attachDocument(tx, ledger, waiting.id, { ...billB, purpose: 'bill', uploadedBy: bob }),
      ).toBe(false);
      // Stored under the rules of a bill, so it cannot become an expense receipt.
      expect(
        await attachDocument(tx, ledger, waiting.id, { ...billB, purpose: 'expense', uploadedBy: ann }),
      ).toBe(false);
      expect(
        await attachDocument(tx, ledger, waiting.id, {
          ...billB,
          purpose: 'bill',
          uploadedBy: ann,
          links: { vendorId: 'v-9' },
        }),
      ).toBe(true);
      expect(
        await attachDocument(tx, ledger, waiting.id, { ...billA, purpose: 'bill', uploadedBy: ann }),
      ).toBe(false);
      expect(await getDocument(tx, ledger, waiting.id)).toMatchObject({
        record: billB,
        links: { vendorId: 'v-9' },
      });
      expect(await readDocument(tx, ledger, waiting.id, { pendingFor: ann })).toBeNull();
      expect((await listDocuments(tx, ledger, billB)).map((row) => row.id)).toEqual([waiting.id]);
    }));

  it('puts a file away, brings it back, and deletes it for good', () =>
    world(async (tx, { orgA, ann }) => {
      const projects = { orgId: orgA, app: 'projects' as const };
      const policy: DocumentPolicy = { maxBytes: MAX_DOCUMENT_BYTES, types: ['image/png', 'text/plain'] };
      const task = { ownerType: 'task', ownerId: randomUUID() };
      const make = (name: string, projectId: string) =>
        storeDocument(tx, projects, {
          purpose: 'attachment',
          record: task,
          links: { projectId },
          name,
          bytes: PNG,
          uploadedBy: ann,
          policy,
        });
      const one = await make('one.png', 'project-1');
      await make('two.png', 'project-1');
      const three = await make('three.png', 'project-2');

      expect(await removeDocuments(tx, projects, task, [one.id])).toBe(1);
      expect(await removeDocuments(tx, projects, task, [one.id])).toBe(0);
      expect((await listDocuments(tx, projects, task)).map((row) => row.name)).toEqual([
        'two.png',
        'three.png',
      ]);
      expect(await readDocument(tx, projects, one.id, task)).toBeNull();
      expect((await getDocument(tx, projects, one.id))?.deletedAt).toBeInstanceOf(Date);
      expect(await restoreDocuments(tx, projects, task, [one.id])).toBe(1);
      expect(await readDocument(tx, projects, one.id, task)).not.toBeNull();

      // The project is deleted for good: its files go, the other project's stay.
      expect(await purgeLinkedDocuments(tx, projects, 'projectId', ['project-1', 'project-9'])).toBe(2);
      expect((await listDocuments(tx, projects, task)).map((row) => row.id)).toEqual([three.id]);
      expect(await purgeDocuments(tx, projects, task)).toBe(1);
      expect(await count(tx, sql`org_id = ${orgA}::uuid`)).toBe(0);
    }));

  it('sweeps expired files, files put away long ago and uploads nobody attached, and nothing else', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      const crew = { orgId: orgA, app: 'crew' as const };
      const photo = { ownerType: 'punch', ownerId: randomUUID() };
      const store = (scope: typeof crew | { orgId: string; app: 'ledger' }, extra: object = {}) =>
        storeDocument(tx, scope, {
          purpose: 'punch_photo',
          record: photo,
          name: 'p.jpg',
          bytes: JPEG,
          uploadedBy: ann,
          policy: CARDS,
          ...extra,
        });
      const kept = await store(crew);
      const future = await store(crew, { expiresAt: new Date(Date.now() + 86_400_000) });
      const expired = await store(crew, { expiresAt: new Date(Date.now() - 1000) });
      const oldDeleted = await store(crew);
      const newDeleted = await store(crew);
      const oldPending = await store(crew, { record: null });
      const newPending = await store(crew, { record: null });
      const otherApp = await store(
        { orgId: orgA, app: 'ledger' },
        { expiresAt: new Date(Date.now() - 1000) },
      );
      const otherOrg = await store({ orgId: orgB, app: 'crew' }, { expiresAt: new Date(Date.now() - 1000) });
      await tx.execute(
        sql`update core.document_files set deleted_at = now() - interval '31 days' where id = ${oldDeleted.id}::uuid`,
      );
      await tx.execute(
        sql`update core.document_files set deleted_at = now() - interval '2 days' where id = ${newDeleted.id}::uuid`,
      );
      await tx.execute(
        sql`update core.document_files set created_at = now() - interval '8 days' where id = ${oldPending.id}::uuid`,
      );

      // An expired file is not read even before the sweep runs.
      expect(await readDocument(tx, crew, expired.id, photo)).toBeNull();
      expect(await readDocument(tx, crew, future.id, photo)).not.toBeNull();
      expect((await listDocuments(tx, crew, photo)).map((row) => row.id)).not.toContain(expired.id);

      expect(await sweepDocuments(tx, crew, { deletedDays: 30, pendingDays: 7 })).toBe(3);
      const left = (
        await tx.execute<{ id: string }>(
          sql`select id::text from core.document_files where org_id in (${orgA}::uuid, ${orgB}::uuid)`,
        )
      ).rows.map((row) => row.id);
      expect(left.sort()).toEqual(
        [kept.id, future.id, newDeleted.id, newPending.id, otherApp.id, otherOrg.id].sort(),
      );
    }));

  it('refuses rows the service would never write, in the table itself', () =>
    world(async (tx, { orgA }) => {
      const insert = (columns: Record<string, unknown>) => {
        const row: Record<string, unknown> = {
          org_id: orgA,
          app: 'crew',
          purpose: 'certification',
          owner_type: 'certification',
          owner_id: 'c-1',
          name: 'a.png',
          content_type: 'image/png',
          size_bytes: 3,
          sha256: 'a'.repeat(64),
          storage: 'db',
          data: Buffer.from([1, 2, 3]),
          ...columns,
        };
        const names = Object.keys(row);
        return tx.transaction((inner) =>
          inner.execute(
            sql`insert into core.document_files (${sql.join(
              names.map((name) => sql.identifier(name)),
              sql`, `,
            )})
                values (${sql.join(
                  names.map((name) => sql`${row[name]}`),
                  sql`, `,
                )})`,
          ),
        );
      };
      await insert({});
      const bad: Record<string, unknown>[] = [
        { app: 'portal' },
        { purpose: 'Has Space' },
        { owner_id: null },
        { owner_type: null },
        { name: 'a/b.png' },
        { name: 'a\nb.png' },
        { name: '' },
        { content_type: 'IMAGE/PNG' },
        { content_type: 'text/html; charset=utf-8' },
        { size_bytes: 4 },
        { size_bytes: -1 },
        { sha256: 'xyz' },
        { storage: 'disk' },
        { data: null },
        { storage: 'object' },
        { storage: 'db', storage_key: 'k' },
        { links: sql`'[]'::jsonb` },
      ];
      for (const columns of bad)
        await expect(insert(columns), JSON.stringify(Object.keys(columns))).rejects.toThrow();
    }));

  it('notices stored bytes that no longer match their checksum', () =>
    world(async (tx, { orgA, ann }) => {
      const crew = { orgId: orgA, app: 'crew' as const };
      const cert = { ownerType: 'certification', ownerId: 'c-1' };
      const file = await storeDocument(tx, crew, {
        purpose: 'certification',
        record: cert,
        name: 'a.png',
        bytes: PNG,
        uploadedBy: ann,
        policy: CARDS,
      });
      const changed = Buffer.from(PNG);
      changed[changed.length - 1] = 99;
      await tx.execute(sql`update core.document_files set data = ${changed} where id = ${file.id}::uuid`);
      await expect(readDocument(tx, crew, file.id, cert)).rejects.toThrow('checksum');
    }));

  it('gives a role nothing until its app grants it, and then only its organization', () =>
    world(async (tx, { orgA, orgB, ann }) => {
      const cert = { ownerType: 'certification', ownerId: 'c-1' };
      const input = {
        purpose: 'certification',
        record: cert,
        name: 'a.png',
        bytes: PNG,
        uploadedBy: ann,
        policy: CARDS,
      };
      const a = await storeDocument(tx, { orgId: orgA, app: 'crew' }, input);
      const b = await storeDocument(tx, { orgId: orgB, app: 'crew' }, input);
      const hasRole =
        (await tx.execute(sql`select 1 from pg_roles where rolname = 'crew_app'`)).rows.length === 1;
      if (!hasRole) return;
      // Crew's own migration grants this role its files. Take that back for this transaction, so
      // the test starts from the table as Core makes it, on a database with or without that migration.
      await tx.execute(sql`revoke all on core.document_files from crew_app`);
      await tx.execute(sql`drop policy if exists crew_documents on core.document_files`);
      const asCrew = async <T>(org: string, run: (inner: Tx) => Promise<T>): Promise<T | 'denied'> => {
        try {
          return await tx.transaction(async (inner) => {
            await inner.execute(sql`set local role crew_app`);
            await inner.execute(sql`select set_config('crew.org_id', ${org}, true)`);
            const result = await run(inner);
            // SET LOCAL outlives a savepoint that is released, so hand the role back here.
            await inner.execute(sql`reset role`);
            return result;
          });
        } catch (error) {
          if (/permission denied/.test(String((error as { cause?: unknown }).cause ?? error)))
            return 'denied';
          throw error;
        }
      };
      // No grant: nothing at all.
      expect(await asCrew(orgA, (inner) => getDocument(inner, { orgId: orgA, app: 'crew' }, a.id))).toBe(
        'denied',
      );
      // A grant and a policy that forgets the organization: the lock still holds.
      await tx.execute(sql`grant select, insert, update, delete on core.document_files to crew_app`);
      await tx.execute(
        sql`create policy test_loose on core.document_files for all to crew_app using (true) with check (true)`,
      );
      expect(
        await asCrew(orgA, (inner) => getDocument(inner, { orgId: orgA, app: 'crew' }, a.id)),
      ).toMatchObject({ id: a.id });
      expect(
        await asCrew(orgA, (inner) => getDocument(inner, { orgId: orgB, app: 'crew' }, b.id)),
      ).toBeNull();
      expect(
        await asCrew(orgA, (inner) => readDocument(inner, { orgId: orgB, app: 'crew' }, b.id, cert)),
      ).toBeNull();
      expect(await asCrew(orgA, (inner) => purgeDocuments(inner, { orgId: orgB, app: 'crew' }, cert))).toBe(
        0,
      );
      await expect(
        asCrew(orgA, (inner) => storeDocument(inner, { orgId: orgB, app: 'crew' }, input)),
      ).rejects.toThrow();
      expect(await count(tx, sql`org_id = ${orgB}::uuid`)).toBe(1);
    }));
});
