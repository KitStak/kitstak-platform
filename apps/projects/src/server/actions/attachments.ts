'use server';
import { z } from 'zod';
import { linkDocument, deleteAttachment, restoreAttachment, uploadAttachment } from '@/server/domain';
import { MAX_ATTACHMENT_BYTES } from '@/lib/constants';
import { runAction } from './_action';
import { uuid } from './schemas';

const uploadSchema = z.object({
  taskId: uuid.nullable().optional(),
  projectId: uuid.optional(),
  file: z
    .instanceof(File, { message: 'Choose a file to upload.' })
    .refine((file) => file.size <= MAX_ATTACHMENT_BYTES, 'Files can be up to 25 MB.'),
});

/** Upload one file. Call with a FormData containing `file` and `taskId` (or `projectId`). */
export async function uploadAttachmentAction(formData: FormData) {
  const input = {
    file: formData.get('file'),
    taskId: (formData.get('taskId') as string | null) || null,
    projectId: (formData.get('projectId') as string | null) || undefined,
  };
  return runAction(
    uploadSchema,
    input,
    async (data, ctx) =>
      uploadAttachment(ctx, {
        taskId: data.taskId ?? null,
        projectId: data.projectId,
        name: data.file.name,
        contentType: data.file.type || 'application/octet-stream',
        bytes: new Uint8Array(await data.file.arrayBuffer()),
      }),
    { permission: 'core.org.read' },
  );
}

const idSchema = z.object({ attachmentId: uuid });
export async function deleteAttachmentAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteAttachment(ctx, data.attachmentId), {
    permission: 'core.org.read',
  });
}
export async function restoreAttachmentAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => restoreAttachment(ctx, data.attachmentId), {
    permission: 'core.org.read',
  });
}

const linkSchema = z.object({
  id: uuid,
  next: z.string().trim().max(64).nullable(),
  previous: z.string().max(64).nullable(),
});
export async function linkDocumentAction(input: z.input<typeof linkSchema>) {
  return runAction(linkSchema, input, (data, ctx) => linkDocument(ctx, data.id, data.next, data.previous), {
    permission: 'core.org.read',
  });
}
