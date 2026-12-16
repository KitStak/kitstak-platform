import { apiRoute } from '@/server/http/api';
import { getProduction } from '@/server/domain/programs/production';

export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params }) => getProduction(ctx, decodeURIComponent(params.key)),
  { permission: 'project:read' },
);
