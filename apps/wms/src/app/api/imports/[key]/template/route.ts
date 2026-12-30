/** `GET /api/imports/[key]/template` — xlsx template (example row + Notes sheet). */
import { fileResponse } from '@kitstak/auth/route-responses';
import { defineRoute } from '@/server/api/define-route';
import { buildImportTemplate, templateFileName } from '@/server/imports';
import { importKeyParamsSchema, requireImport } from '@/server/repositories/platform-imports';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const GET = defineRoute({
  permission: 'session',
  params: importKeyParamsSchema,
  handler: async ({ auth, params }) => {
    const def = requireImport(auth, params.key);
    const bytes = await buildImportTemplate(def);
    return fileResponse(
      { fileName: templateFileName(def), contentType: XLSX_MIME, body: bytes },
      { keepName: true, headers: { 'Content-Length': String(bytes.length) } },
    );
  },
});
