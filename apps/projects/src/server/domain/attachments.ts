/**
 * Files on tasks and projects. The file itself (its bytes, checksum and detected type) is kept by the
 * shared documents service, `@kitstak/documents`, as app `projects`. `pm.attachments` is the
 * Projects record of what it is attached to: the project, the task, the comment and the name. The
 * two share one id and are written in one transaction. The record decides who may read the file, so
 * every read checks it first (GET /api/v1/attachments/[id]).
 *
 * A file an earlier release kept in the public Blob store (`storage = 'blob'`) is not in the service.
 * It is read from there on the server until it is brought in (docs/architecture/CAPABILITY_REGISTRY.md
 * 8.2). Its address opens for anyone who has it, so it never goes to a browser (F-217).
 */
import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  DocumentRefusedError,
  UNKNOWN_TYPE,
  readDocument,
  removeDocuments,
  restoreDocuments,
  storeDocument,
  type DocumentOwner,
  type DocumentPolicy,
  type DocumentRecord,
} from '@kitstak/documents';
import { nativeCodes, setNativeCode } from '@kitstak/db/native-catalog';
import { db } from '@/server/db';
import { attachments } from '@/server/db/schema';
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

/**
 * Work comes with every kind of file, so any file is kept. The service says what it is from its
 * bytes: pages, drawings with scripts and scripts are plain text, and bytes it does not know are a
 * download.
 */
const FILES: DocumentPolicy = {
  maxBytes: MAX_ATTACHMENT_BYTES,
  types: [
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/heic',
    'image/avif',
    'application/pdf',
    'application/zip',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'application/json',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'audio/mpeg',
    'audio/mp4',
    'audio/wav',
    UNKNOWN_TYPE,
  ],
};

const filesOf = (ctx: DomainContext): DocumentOwner => ({ orgId: ctx.orgId, app: 'projects' });

/** What a file belongs to in the service: its task, or the project itself. A task keeps its id when it moves. */
const recordOf = (row: { readonly taskId: string | null; readonly projectId: string }): DocumentRecord =>
  row.taskId ? { ownerType: 'task', ownerId: row.taskId } : { ownerType: 'project', ownerId: row.projectId };

export interface UploadInput {
  readonly projectId?: string;
  readonly taskId?: string | null;
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export async function uploadAttachment(ctx: DomainContext, input: UploadInput): Promise<AttachmentDTO> {
  // The ids come from the rows that were checked, not from the request: a file is found by its owner's
  // id as text, so there may be only one spelling of it.
  let place: { projectId: string; taskId: string | null };
  if (input.taskId) {
    const { task } = await requireTask(ctx, input.taskId, 'file:upload');
    place = { projectId: task.projectId, taskId: task.id };
  } else if (input.projectId) {
    const { project } = await requireProject(ctx, { id: input.projectId }, 'file:upload');
    place = { projectId: project.id, taskId: null };
  } else {
    throw invalid('Choose a task or project for this file.');
  }
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw invalid('Files can be up to 25 MB.');
  const [row] = await db.transaction(async (tx) => {
    const file = await storeDocument(tx, filesOf(ctx), {
      purpose: 'attachment',
      record: recordOf(place),
      name: input.name,
      bytes: input.bytes,
      declaredType: input.contentType,
      uploadedBy: ctx.userId,
      policy: FILES,
    }).catch((error: unknown) => {
      if (error instanceof DocumentRefusedError && error.reason === 'name')
        throw invalid('Give the file a name and try again.');
      throw error;
    });
    const inserted = await tx
      .insert(attachments)
      .values({
        id: file.id,
        orgId: ctx.orgId,
        ...place,
        name: file.name,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
        storage: 'db',
        uploadedBy: ctx.userId,
      })
      .returning(META);
    await logActivity(tx, ctx, {
      verb: 'attachment.added',
      entityType: 'attachment',
      entityId: inserted[0].id,
      ...place,
      after: { name: file.name, size: file.sizeBytes },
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
  /** The file itself, or a stream of one that is still in the public Blob store. Never its address. */
  readonly body: Uint8Array | ReadableStream<Uint8Array>;
}

const PUBLIC_BLOB_HOST = '.public.blob.vercel-storage.com';

/** Reads a file an earlier release kept in the public Blob store. Only that store is ever asked. */
async function readPublicBlob(address: string | null): Promise<ReadableStream<Uint8Array>> {
  const url = address && URL.canParse(address) ? new URL(address) : null;
  if (url?.protocol !== 'https:' || !url.hostname.endsWith(PUBLIC_BLOB_HOST)) throw notFound('That file');
  const answer = await fetch(url, { cache: 'no-store', redirect: 'error' });
  if (answer.status === 404) throw notFound('That file');
  if (!answer.ok || !answer.body) throw new Error(`The Blob store answered ${answer.status}`);
  return answer.body;
}

export async function readAttachment(ctx: DomainContext, attachmentId: string): Promise<AttachmentContent> {
  const [row] = await db
    .select(META)
    .from(attachments)
    .where(
      and(eq(attachments.id, attachmentId), eq(attachments.orgId, ctx.orgId), isNull(attachments.deletedAt)),
    );
  if (!row) throw notFound('That file');
  await requireProject(ctx, { id: row.projectId });
  if (row.storage === 'blob')
    return {
      name: row.name,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      body: await readPublicBlob(row.storageKey),
    };
  const file = await readDocument(db, filesOf(ctx), row.id, recordOf(row));
  if (!file) throw notFound('That file');
  return {
    name: file.name,
    contentType: file.contentType,
    sizeBytes: file.sizeBytes,
    body: file.bytes,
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
    await removeDocuments(tx, filesOf(ctx), recordOf(row), [row.id]);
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
  const [restored] = await db.transaction(async (tx) => {
    await restoreDocuments(tx, filesOf(ctx), recordOf(row), [row.id]);
    return tx
      .update(attachments)
      .set({ deletedAt: null })
      .where(eq(attachments.id, attachmentId))
      .returning(META);
  });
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
