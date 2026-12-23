/**
 * File attachments (item files, update attachments, files columns). The file itself is kept by the
 * shared documents service, `@kitstak/documents`, as app `crm`. `crm.files` is the CRM record of what
 * it is attached to, under the same id, written in the same transaction, and it decides who may read
 * the file. A file uploaded before CRM 0013 has a `storageKey` and is read from the object store.
 */
import { cutText } from '@kitstak/contracts/cut-text';
import {
  DocumentRefusedError,
  MAX_DOCUMENT_BYTES,
  UNKNOWN_TYPE,
  downloadHeaders,
  readDocument,
  removeDocuments,
  storeDocument,
  type DocumentOwner,
  type DocumentRecord,
} from '@kitstak/documents';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { files, updates } from '@/server/db/schema';
import { env } from '@/server/env';
import { BadRequestError, NotFoundError, PayloadTooLargeError, ValidationError } from '@/server/http/errors';
import { publish } from '@/server/realtime/publisher';
import { localObjectPath, objectStore, uploadRoot } from '@/server/storage';
import { requireBoard, requireItem } from './access';
import { logActivity } from './activity';
import { inTransaction, type ServiceContext } from './context';
import { adminMay } from '../rbac/authorize';
import type { FileDto } from './contracts/dto';

type FileRow = typeof files.$inferSelect;

/** Allowed MIME types (exact) and prefixes. Anything else is rejected. */
const ALLOWED_MIME = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'video/mp4',
  'audio/mpeg',
]);
/** Office files from before 2007. The service cannot tell them from their bytes, so they are always a download. */
const OLD_OFFICE_MIME = new Set([
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
]);
/** What the bytes may turn out to be. Phones send QuickTime and M4A files under the MP4 and MP3 names. */
const STORED_TYPES = [
  ...[...ALLOWED_MIME].filter((mime) => !OLD_OFFICE_MIME.has(mime)),
  'video/quicktime',
  'audio/mp4',
  UNKNOWN_TYPE,
];
/** The service's policy, plus what a picture or video opened in its own tab needs to draw itself. */
const VIEW_POLICY =
  "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";

const filesOf = (ctx: ServiceContext): DocumentOwner => ({ orgId: ctx.orgId, app: 'crm' });
const recordOf = (itemId: string): DocumentRecord => ({ ownerType: 'item', ownerId: itemId });

const SIGNATURES: Record<string, (bytes: Uint8Array) => boolean> = {
  'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46,
  'image/webp': (b) =>
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45,
  'application/pdf': (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46,
  'application/zip': (b) => b[0] === 0x50 && b[1] === 0x4b,
};

export function toFileDto(row: FileRow): FileDto {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    boardId: row.boardId,
    itemId: row.itemId,
    updateId: row.updateId,
    columnKey: row.columnKey,
    uploadedBy: row.uploadedBy,
    createdAt: row.createdAt.toISOString(),
    // Org in the path: an <img> or a new tab cannot send the x-org-id header.
    url: `/api/v1/orgs/${row.orgId}/files/${row.id}`,
  };
}

function assertStorageKey(storageKey: string): void {
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(storageKey)) throw new BadRequestError('Invalid storage key');
}

/** Resolve a storage key to an absolute local path, refusing anything that escapes the root. */
export function storagePath(storageKey: string): string {
  assertStorageKey(storageKey);
  return localObjectPath(uploadRoot(), storageKey);
}

/** Strip path separators and control characters from a display file name. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = cutText(base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim(), 200);
  return cleaned.length > 0 ? cleaned : 'file';
}

export function validateUpload(input: {
  name: string;
  mime: string;
  size: number;
  bytes: Uint8Array;
}): string {
  const mime = input.mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (input.size <= 0) throw new ValidationError([{ path: 'file', message: 'The file is empty' }]);
  if (input.size > env.MAX_UPLOAD_BYTES) throw new PayloadTooLargeError(env.MAX_UPLOAD_BYTES);
  if (!ALLOWED_MIME.has(mime))
    throw new ValidationError([
      { path: 'file', message: `Files of type "${mime || 'unknown'}" are not allowed` },
    ]);
  const signature = SIGNATURES[mime];
  if (signature && !signature(input.bytes)) {
    throw new ValidationError([{ path: 'file', message: 'The file content does not match its type' }]);
  }
  return mime;
}

export interface UploadInput {
  readonly itemId: string;
  readonly updateId?: string | null;
  readonly columnKey?: string | null;
  readonly file: File;
}

export async function uploadFile(ctx: ServiceContext, input: UploadInput): Promise<FileDto> {
  const { item } = await requireItem(ctx, input.itemId, 'write');
  if (input.updateId) {
    const [update] = await ctx.db
      .select({ itemId: updates.itemId })
      .from(updates)
      .where(and(eq(updates.id, input.updateId), eq(updates.orgId, ctx.orgId), isNull(updates.deletedAt)))
      .limit(1);
    if (!update || update.itemId !== item.id) throw new NotFoundError('Update');
  }
  if (input.file.size > env.MAX_UPLOAD_BYTES) throw new PayloadTooLargeError(env.MAX_UPLOAD_BYTES);
  const bytes = new Uint8Array(await input.file.arrayBuffer());
  const mime = validateUpload({
    name: input.file.name,
    mime: input.file.type,
    size: bytes.byteLength,
    bytes,
  });
  try {
    return await inTransaction(ctx, async (tx) => {
      // Read again and locked: the item may have moved to another board while the file was read.
      const { board } = await requireItem(tx, item.id, 'write', { forUpdate: true });
      const file = await storeDocument(tx.db, filesOf(tx), {
        purpose: 'attachment',
        record: recordOf(item.id),
        name: sanitizeFileName(input.file.name),
        bytes,
        declaredType: mime,
        uploadedBy: tx.userId,
        policy: { maxBytes: Math.min(env.MAX_UPLOAD_BYTES, MAX_DOCUMENT_BYTES), types: STORED_TYPES },
      });
      const [row] = await tx.db
        .insert(files)
        .values({
          id: file.id,
          orgId: tx.orgId,
          boardId: board.id,
          itemId: item.id,
          updateId: input.updateId ?? null,
          columnKey: input.columnKey ?? null,
          uploadedBy: tx.userId,
          name: file.name,
          mime: OLD_OFFICE_MIME.has(mime) ? mime : file.contentType,
          size: file.sizeBytes,
          checksum: file.sha256,
        })
        .returning();
      if (!row) throw new Error('File insert returned no row');
      await logActivity(tx, {
        boardId: board.id,
        itemId: item.id,
        action: 'file.uploaded',
        after: { fileId: row.id, name: row.name },
      });
      await publish(tx.db, {
        type: 'files.changed',
        orgId: tx.orgId,
        boardId: board.id,
        ids: [item.id],
        actorId: tx.userId,
      });
      return toFileDto(row);
    });
  } catch (error) {
    if (!(error instanceof DocumentRefusedError)) throw error;
    if (error.reason === 'too_large') throw new PayloadTooLargeError(MAX_DOCUMENT_BYTES);
    throw new ValidationError([
      {
        path: 'file',
        message:
          error.reason === 'name'
            ? 'Give the file a name and try again'
            : 'The file content does not match its type',
      },
    ]);
  }
}

export async function listItemFiles(ctx: ServiceContext, itemId: string): Promise<FileDto[]> {
  await requireItem(ctx, itemId, 'read');
  const rows = await ctx.db
    .select()
    .from(files)
    .where(and(eq(files.itemId, itemId), eq(files.orgId, ctx.orgId), isNull(files.deletedAt)))
    .orderBy(desc(files.createdAt));
  return rows.map(toFileDto);
}

export async function listBoardFiles(ctx: ServiceContext, boardId: string): Promise<FileDto[]> {
  await requireBoard(ctx, boardId, 'read');
  const rows = await ctx.db
    .select()
    .from(files)
    .where(and(eq(files.boardId, boardId), eq(files.orgId, ctx.orgId), isNull(files.deletedAt)))
    .orderBy(desc(files.createdAt))
    .limit(1_000);
  return rows.map(toFileDto);
}

async function requireFile(ctx: ServiceContext, fileId: string): Promise<FileRow> {
  const [row] = await ctx.db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.orgId, ctx.orgId), isNull(files.deletedAt)))
    .limit(1);
  if (!row) throw new NotFoundError('File');
  if (row.boardId) {
    try {
      await requireBoard(ctx, row.boardId, 'read');
    } catch {
      throw new NotFoundError('File');
    }
  }
  return row;
}

interface FileContent {
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly bytes: Uint8Array;
}

async function readStored(ctx: ServiceContext, row: FileRow): Promise<FileContent | null> {
  return row.itemId ? readDocument(ctx.db, filesOf(ctx), row.id, recordOf(row.itemId)) : null;
}

/** A file uploaded before the documents service. */
async function readObject(row: FileRow, storageKey: string): Promise<FileContent | null> {
  assertStorageKey(storageKey);
  const bytes = await objectStore().get(storageKey);
  return bytes && { name: row.name, contentType: row.mime, sizeBytes: bytes.byteLength, bytes };
}

export interface FileDownload {
  readonly body: Uint8Array;
  readonly headers: Record<string, string>;
}

export async function readFileForDownload(
  ctx: ServiceContext,
  fileId: string,
  forceDownload: boolean,
): Promise<FileDownload> {
  const row = await requireFile(ctx, fileId);
  const file = row.storageKey === null ? await readStored(ctx, row) : await readObject(row, row.storageKey);
  if (!file) throw new NotFoundError('File', 'The file content is no longer available');
  return {
    body: file.bytes,
    headers: {
      ...downloadHeaders(file, { inline: !forceDownload }),
      'Content-Security-Policy': VIEW_POLICY,
    },
  };
}

export async function deleteFile(ctx: ServiceContext, fileId: string): Promise<{ id: string }> {
  return inTransaction(ctx, async (tx) => {
    const row = await requireFile(tx, fileId);
    if (row.boardId) await requireBoard(tx, row.boardId, 'write');
    if (
      tx.userId &&
      row.uploadedBy !== tx.userId &&
      !adminMay(tx, 'crm.boards.read_all') &&
      row.boardId === null
    ) {
      throw new NotFoundError('File');
    }
    await tx.db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, fileId));
    if (row.storageKey === null && row.itemId)
      await removeDocuments(tx.db, filesOf(tx), recordOf(row.itemId), [row.id]);
    await logActivity(tx, {
      boardId: row.boardId,
      itemId: row.itemId,
      action: 'file.deleted',
      before: { fileId, name: row.name },
    });
    await publish(tx.db, {
      type: 'files.changed',
      orgId: tx.orgId,
      boardId: row.boardId,
      ids: row.itemId ? [row.itemId] : [],
      actorId: tx.userId,
    });
    return { id: fileId };
  });
}
