/**
 * F-42: many label files open as one merged file, so one click opens one tab and the browser
 * never blocks it. The per-label files stay as they are.
 */
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { withWriteTx } from '@/server/db/sql';
import { mergeLabelBytes, mergeLabelFiles } from '@/server/repositories/label-files-merge';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(() => w.close());

const auth = (userId: string) => ({ user: { id: userId } }) as unknown as AuthContext;

async function pdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([288, 432]);
  return await doc.save();
}

const storeLabel = async (name: string, bytes: Uint8Array, uploadedBy: string | null = w.userId) =>
  (
    await withWriteTx(
      w.db,
      async (tx) => await w.files.store(tx, { name, bytes, purpose: 'print', uploadedBy }),
    )
  ).id;

describe('merged label file', () => {
  it('merges PDF labels into one PDF with every page in order and keeps the originals', async () => {
    const ids = [
      await storeLabel('a.pdf', await pdf(1)),
      await storeLabel('b.pdf', await pdf(2)),
      await storeLabel('c.pdf', await pdf(1)),
    ];
    const r = await mergeLabelFiles(w.db, auth(w.userId), ids, w.files);
    expect(r).toMatchObject({ count: 3, format: 'PDF' });
    expect(ids).not.toContain(r.fileId);
    const merged = await w.files.read(w.db, r.fileId);
    expect(merged.record.mime).toBe('application/pdf');
    expect((await PDFDocument.load(merged.bytes)).getPageCount()).toBe(4);
    // The merged file belongs to the caller, so the files route lets them open it.
    expect(merged.record.uploadedBy).toBe(w.userId);
    for (const id of ids) expect((await w.files.read(w.db, id)).record.id).toBe(id);
  });

  it('hands back a single label as it is', async () => {
    const id = await storeLabel('a.pdf', await pdf(1));
    expect(await mergeLabelFiles(w.db, auth(w.userId), [id, id], w.files)).toEqual({
      fileId: id,
      count: 1,
      format: 'PDF',
    });
  });

  it('refuses a file the caller may not read', async () => {
    const other = (
      await w.db
        .insert(schema.users)
        .values({ email: 'other@test.io', name: 'Other', passwordHash: 'x', role: 'operator' })
        .returning()
    )[0].id;
    const mine = await storeLabel('a.pdf', await pdf(1));
    const theirs = await storeLabel('b.pdf', await pdf(1), other);
    await expect(mergeLabelFiles(w.db, auth(w.userId), [mine, theirs], w.files)).rejects.toThrow(
      /not found/i,
    );
  });

  it('joins ZPL labels and refuses a mix of PDF and ZPL', async () => {
    const zpl = new TextEncoder().encode('^XA^FDone^FS^XZ');
    const out = await mergeLabelBytes([
      { mime: 'application/x-zpl', bytes: zpl },
      { mime: 'application/x-zpl', bytes: zpl },
    ]);
    expect(out.format).toBe('ZPL');
    expect(new TextDecoder().decode(out.bytes)).toBe('^XA^FDone^FS^XZ\n^XA^FDone^FS^XZ');
    await expect(
      mergeLabelBytes([
        { mime: 'application/pdf', bytes: await pdf(1) },
        { mime: 'application/x-zpl', bytes: zpl },
      ]),
    ).rejects.toThrow(/one format/);
  });
});
