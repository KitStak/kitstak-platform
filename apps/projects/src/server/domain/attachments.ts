/**
 * File attachments. Storage: a private Vercel Blob store when BLOB_READ_WRITE_TOKEN is set, otherwise
 * the bytes go into pm.attachments.data (works everywhere, incl. serverless). Downloads always go through
 * GET /api/v1/attachments/[id], which sends the bytes itself: a storage address never reaches a browser,
 * so access is checked on every read (F-199).
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { nativeCodes, setNativeCode } from '@kitstak/db/native-catalog';
import { db } from '@/server/db';
import { attachments } from '@/server/db/schema';
import { env } from '@/server/env';
import { invalid, notFound } from '@/server/errors';
import { MAX_ATTACHMENT_BYTES } from '@/lib/constants';
import type { AttachmentDTO } from '@/lib/types';
import { toAttachmentDTO, type DomainContext } from './_shared';
import { requireProject, requireTask } from './access';
import { logActivity } from './activity';

/** Columns without the bytes (lists never load file contents). */
const META = {
  id: attachments.id,
  orgId: attachments.orgId,
  projectId: attachments.projectId,
  taskId: attachments.taskId,
  commentId: attachments.commentId,
  name: attachments.name,
  contentType: attachments.contentType,
  sizeBytes: attachments.sizeBytes,
  storage: attachments.storage,
  storageKey: attachments.storageKey,
  uploadedBy: attachments.uploadedBy,
  createdAt: attachments.createdAt,
  deletedAt: attachments.deletedAt,
};

const BLOCKED_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
]);

function safeName(name: string): string {
  const cleaned = name.replace(/[\\/\0\r\n]/g, '_').trim();
  return cutText(cleaned || 'file', 200);
}

export interface UploadInput {
  readonly projectId?: string;
  readonly taskId?: string | null;
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export async function uploadAttachment(ctx: DomainContext, input: UploadInput): Promise<AttachmentDTO> {
  let projectId = input.projectId;
  if (input.taskId) {
    const { task } = await requireTask(ctx, input.taskId, 'file:upload');
    projectId = task.projectId;
  } else if (projectId) {
    await requireProject(ctx, { id: projectId }, 'file:upload');
  } else {
    throw invalid('Choose a task or project for this file.');
  }
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw invalid('Files can be up to 25 MB.');
  const name = safeName(input.name);
  // Active content is stored as a download-only binary so it can never render in our origin.
  const contentType =
    BLOCKED_TYPES.has(input.contentType.toLowerCase()) || !input.contentType
      ? 'application/octet-stream'
      : input.contentType;
  let storage: 'db' | 'blob' = 'db';
  let storageKey: string | null = null;
  let data: Buffer | null = Buffer.from(input.bytes);
  if (env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(
      `projects/${ctx.orgId}/${projectId}/${crypto.randomUUID()}-${name}`,
      Buffer.from(input.bytes),
      {
        // Vercel refuses this for a store that was created as public, so a file can never land in one.
        access: 'private',
        contentType,
        token: env.BLOB_READ_WRITE_TOKEN,
        addRandomSuffix: false,
      },
    );
    storage = 'blob';
    storageKey = blob.url;
    data = null;
  }
  const [row] = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(attachments)
      .values({
        orgId: ctx.orgId,
        projectId: projectId as string,
        taskId: input.taskId ?? null,
        name,
        contentType,
        sizeBytes: input.bytes.byteLength,
        storage,
        storageKey,
        data,
        uploadedBy: ctx.userId,
      })
      .returning(META);
    await logActivity(tx, ctx, {
      verb: 'attachment.added',
      entityType: 'attachment',
      entityId: inserted[0].id,
      projectId: projectId as string,
      taskId: input.taskId ?? null,
      after: { name, size: input.bytes.byteLength },
    });
    return inserted;
  });
  return toAttachmentDTO(row);
}

export async function listTaskAttachments(ctx: DomainContext, taskId: string): Promise<AttachmentDTO[]> {
  await requireTask(ctx, taskId);
  const rows = await db
    .select(META)
    .from(attachments)
    .where(and(eq(attachments.taskId, taskId), isNull(attachments.deletedAt)))
    .orderBy(desc(attachments.createdAt));
  return rows.map(toAttachmentDTO);
}

/** Every file in a project (Files tab), newest first, with the task it belongs to. */
export async function listProjectAttachments(
  ctx: DomainContext,
  projectId: string,
): Promise<AttachmentDTO[]> {
  await requireProject(ctx, { id: projectId });
  const rows = await db
    .select(META)
    .from(attachments)
    .where(and(eq(attachments.projectId, projectId), isNull(attachments.deletedAt)))
    .orderBy(desc(attachments.createdAt))
    .limit(1000);
  const codes = await nativeCodes(
    db,
    ctx.orgId,
    'document',
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({ ...toAttachmentDTO(row), documentCode: codes.get(row.id) ?? null }));
}

export interface AttachmentContent {
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  /** The file itself, from the database or streamed from Blob. Never an address to send a browser to. */
  readonly body: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
}

/** Reads a stored object on the server, with the store's token. */
async function readBlob(storageKey: string | null): Promise<ReadableStream<Uint8Array>> {
  if (!storageKey) throw notFound('That file');
  const { get } = await import('@vercel/blob');
  const blob = await get(storageKey, { access: 'private', token: env.BLOB_READ_WRITE_TOKEN });
  if (blob?.statusCode !== 200) throw notFound('That file');
  return blob.stream;
}

export async function readAttachment(ctx: DomainContext, attachmentId: string): Promise<AttachmentContent> {
  const [row] = await db
    .select()
    .from(attachments)
    .where(
      and(eq(attachments.id, attachmentId), eq(attachments.orgId, ctx.orgId), isNull(attachments.deletedAt)),
    );
  if (!row) throw notFound('That file');
  await requireProject(ctx, { id: row.projectId });
  return {
    name: row.name,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    body: row.storage === 'blob' ? await readBlob(row.storageKey) : new Uint8Array(row.data ?? []),
  };
}

export async function deleteAttachment(ctx: DomainContext, attachmentId: string): Promise<void> {
  const [row] = await db
    .select(META)
    .from(attachments)
    .where(
      and(eq(attachments.id, attachmentId), eq(attachments.orgId, ctx.orgId), isNull(attachments.deletedAt)),
    );
  if (!row) throw notFound('That file');
  await requireProject(
    ctx,
    { id: row.projectId },
    row.uploadedBy === ctx.userId ? 'file:upload' : 'task:delete',
  );
  await db.transaction(async (tx) => {
    await tx.update(attachments).set({ deletedAt: new Date() }).where(eq(attachments.id, attachmentId));
    await logActivity(tx, ctx, {
      verb: 'attachment.deleted',
      entityType: 'attachment',
      entityId: attachmentId,
      projectId: row.projectId,
      taskId: row.taskId,
      before: { name: row.name },
    });
  });
}

export async function restoreAttachment(ctx: DomainContext, attachmentId: string): Promise<AttachmentDTO> {
  const [row] = await db
    .select(META)
    .from(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.orgId, ctx.orgId)));
  if (!row) throw notFound('That file');
  await requireProject(ctx, { id: row.projectId }, 'file:upload');
  const [restored] = await db
    .update(attachments)
    .set({ deletedAt: null })
    .where(eq(attachments.id, attachmentId))
    .returning(META);
  return toAttachmentDTO(restored);
}

export async function linkDocument(
  ctx: DomainContext,
  id: string,
  next: string | null,
  previous: string | null,
) {
  const [row] = await db
    .select(META)
    .from(attachments)
    .where(and(eq(attachments.id, id), eq(attachments.orgId, ctx.orgId), isNull(attachments.deletedAt)));
  if (!row) throw notFound('That file');
  await requireProject(ctx, { id: row.projectId }, 'task:delete');
  await db.transaction(async (tx) => {
    if (
      !(await setNativeCode(tx, ctx, 'document', id, next, previous, async (before, after) => {
        await logActivity(tx, ctx, {
          verb: 'attachment.document_linked',
          entityType: 'attachment',
          entityId: id,
          projectId: row.projectId,
          taskId: row.taskId,
          field: 'documentCode',
          before: { documentCode: before },
          after: { documentCode: after },
        });
      }))
    )
      throw invalid('Check the document code or refresh the file.');
  });
}
