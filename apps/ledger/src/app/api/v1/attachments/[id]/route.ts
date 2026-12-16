import { apiFileRoute } from '@/server/http/api';
import { readAttachment } from '@/server/domain/attachments';

/** `GET /api/v1/attachments/[id]` (SPEC 5.7): one file, after the access check. `?download=1` saves it. */
export const GET = apiFileRoute<{ id: string }>(
  async ({ ctx, params, searchParams }) => {
    const file = await readAttachment(ctx, params.id);
    return {
      fileName: file.name,
      contentType: file.contentType,
      body: file.bytes,
      inline: searchParams.get('download') !== '1',
    };
  },
  { permission: 'role' },
);
