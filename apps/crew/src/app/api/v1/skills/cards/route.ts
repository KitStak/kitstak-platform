/** POST /api/v1/skills/cards (SPEC 6.1 `/skills`): the photo or PDF of a card, at most 5 MB. Form fields `certId` and `file`. Needs `skills:manage`. */
import { uploadCard } from '@/server/domain/skills';
import { DomainError } from '@/server/errors';
import { apiUploadRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export const POST = apiUploadRoute(
  async ({ ctx, form }) => {
    const file = form.get('file');
    const certId = form.get('certId');
    if (!(file instanceof File))
      throw new DomainError('VALIDATION', 'Take a photo of the card, or pick a file.');
    if (typeof certId !== 'string' || !certId)
      throw new DomainError('VALIDATION', 'Save the card first, then add its copy.');
    return uploadCard(ctx, {
      certId,
      name: file.name,
      contentType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  },
  { permission: 'skills:manage' },
);
