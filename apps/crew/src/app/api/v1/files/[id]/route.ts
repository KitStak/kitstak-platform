/** GET /api/v1/files/[id] (SPEC 5.8): a card copy, after the access check on every read. `?download=1` saves it. */
import { readCard } from '@/server/domain/skills';
import { apiFileRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiFileRoute<{ id: string }>(
  async ({ ctx, params, searchParams }) => {
    const file = await readCard(ctx, params.id);
    return {
      fileName: file.name,
      contentType: file.contentType,
      body: file.bytes,
      inline: searchParams.get('download') !== '1',
    };
  },
  { permission: ['crew:read', 'self:read'] },
);
