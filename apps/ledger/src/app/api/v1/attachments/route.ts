import { apiUploadRoute } from '@/server/http/api';
import { uploadBillFile } from '@/server/domain/attachments';
import { DomainError } from '@/server/errors';

export const maxDuration = 30;

/** `POST /api/v1/attachments` (SPEC 5.7): one photo or PDF of a bill (`file`, optional `billId`), at most 10 MB. */
export const POST = apiUploadRoute(
  async ({ ctx, form }) => {
    const file = form.get('file');
    if (!(file instanceof File)) throw new DomainError('VALIDATION', 'Pick a photo or PDF of the bill.');
    const billId = form.get('billId');
    const bytes = new Uint8Array(await file.arrayBuffer());
    return uploadBillFile(ctx, { billId: typeof billId === 'string' && billId ? billId : null, name: file.name, contentType: file.type, bytes });
  },
  { rights: ['bill:enter'] },
);
