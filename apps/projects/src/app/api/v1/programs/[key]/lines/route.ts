import { apiRoute } from '@/server/http/api';
import { listLines } from '@/server/domain/programs/lines';

/** GET /api/v1/programs/:key/lines: the program's production lines, active first. */
export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params }) => listLines(ctx, decodeURIComponent(params.key)),
  { permission: 'project:read' },
);
