import { projectRef } from '@/server/http/project-param';
import { apiRoute } from '@/server/http/api';
import { getProjectDetail } from '@/server/domain';

/** `[key]` is the project key (OPS) or id. */
export const GET = apiRoute<{ key: string }>(
  async ({ ctx, params }) => getProjectDetail(ctx, projectRef(params.key)),
  { permission: 'project:read' },
);
