/**
 * One printable file from many stored label files (F-42). Bulk Create, Reprint and Return
 * labels hand back one file id per label; the browser can open only one tab per click, so the
 * labels are merged here and the click opens the merged file. The per-label files stay as they
 * are (order detail, shipment history and carrier details still open them one by one).
 */
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';
import { mapSeq, withWriteTx } from '@/server/db/sql';
import { MIME, fileStore, type FileStore } from '@/server/files';
import { idSchema } from './platform-common';
import { authorizeFileRead } from './platform-files';

/** Largest bulk label selection the orders grid sends in one request. */
export const MAX_MERGED_LABELS = 1000;

export const mergeLabelFilesSchema = z.object({
  ids: z.array(idSchema).min(1).max(MAX_MERGED_LABELS),
});

export interface MergedLabels {
  readonly bytes: Uint8Array;
  readonly format: 'PDF' | 'ZPL';
}

/**
 * Merges label files of one format: PDF pages in order into one PDF, or ZPL documents one
 * after another. Mixed formats can't print as one file, so they are refused.
 */
export async function mergeLabelBytes(
  files: readonly { readonly mime: string; readonly bytes: Uint8Array }[],
): Promise<MergedLabels> {
  const pdfs = files.filter((f) => f.mime === MIME.pdf);
  if (pdfs.length > 0 && pdfs.length < files.length)
    throw new AppError('VALIDATION', 'Select labels of one format (PDF or ZPL) to print together.');
  if (pdfs.length === files.length) {
    const merged = await PDFDocument.create();
    for (const f of files) {
      const src = await PDFDocument.load(f.bytes);
      for (const page of await merged.copyPages(src, src.getPageIndices())) merged.addPage(page);
    }
    return { bytes: await merged.save(), format: 'PDF' };
  }
  const decoder = new TextDecoder();
  return {
    bytes: new TextEncoder().encode(files.map((f) => decoder.decode(f.bytes)).join('\n')),
    format: 'ZPL',
  };
}

/**
 * `POST /api/files/merge-labels`: one stored file holding every label the caller may read.
 * A single id comes back as it is; several are merged into a new print file owned by the caller.
 */
export async function mergeLabelFiles(
  db: AppDb,
  auth: AuthContext,
  ids: readonly string[],
  store: FileStore = fileStore(),
): Promise<{ readonly fileId: string; readonly count: number; readonly format: 'PDF' | 'ZPL' }> {
  const unique = [...new Set(ids)];
  for (const id of unique) await authorizeFileRead(db, store, auth, id);
  const files = await mapSeq(unique, async (id) => {
    const { record, bytes } = await store.read(db, id);
    return { mime: record.mime, bytes: new Uint8Array(bytes) };
  });
  if (unique.length === 1) {
    const only = files[0];
    return { fileId: unique[0] as string, count: 1, format: only?.mime === MIME.pdf ? 'PDF' : 'ZPL' };
  }
  const { bytes, format } = await mergeLabelBytes(files);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
  const file = await withWriteTx(
    db,
    async (tx) =>
      await store.store(tx, {
        name: `Labels ${unique.length} ${stamp}.${format === 'PDF' ? 'pdf' : 'zpl'}`,
        bytes,
        purpose: 'print',
        uploadedBy: auth.user.id,
        ownerEntityType: null,
        ownerEntityId: null,
      }),
  );
  return { fileId: file.id, count: unique.length, format };
}
