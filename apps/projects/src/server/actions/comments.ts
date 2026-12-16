'use server';
import { z } from 'zod';
import { deleteComment, editComment, restoreComment, toggleReaction } from '@/server/domain';
import { addSchema, addCommentOperation } from '@/server/operations/comments';
import { runAction } from './_action';
import { uuid } from './schemas';

export async function addCommentAction(input: z.input<typeof addSchema>) {
  return runAction(addCommentOperation.schema, input, addCommentOperation.run, {
    permission: 'core.org.read',
  });
}

const editSchema = z.object({ commentId: uuid, body: z.string().trim().min(1).max(20_000) });
export async function editCommentAction(input: z.input<typeof editSchema>) {
  return runAction(editSchema, input, (data, ctx) => editComment(ctx, data.commentId, data.body), {
    permission: 'core.org.read',
  });
}

const idSchema = z.object({ commentId: uuid });
export async function deleteCommentAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => deleteComment(ctx, data.commentId), {
    permission: 'core.org.read',
  });
}
export async function restoreCommentAction(input: z.input<typeof idSchema>) {
  return runAction(idSchema, input, (data, ctx) => restoreComment(ctx, data.commentId), {
    permission: 'core.org.read',
  });
}

const reactSchema = z.object({ commentId: uuid, emoji: z.string().min(1).max(16) });
export async function toggleReactionAction(input: z.input<typeof reactSchema>) {
  return runAction(reactSchema, input, (data, ctx) => toggleReaction(ctx, data.commentId, data.emoji), {
    permission: 'core.org.read',
    revalidate: false,
  });
}
