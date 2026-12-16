/**
 * `POST /api/files/merge-labels` `{ ids }`: one stored file holding every label, so a bulk label
 * action opens one tab. Each file is authorized like `GET /api/files/[id]`; otherwise 404.
 */
import { defineRoute } from '@/server/api/define-route';
import { mergeLabelFiles, mergeLabelFilesSchema } from '@/server/repositories/label-files-merge';

export const POST = defineRoute({
  permission: 'session',
  body: mergeLabelFilesSchema,
  transaction: false,
  handler: async ({ db, auth, body }) => await mergeLabelFiles(db, auth, body.ids),
});
