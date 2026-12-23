import { apiRoute } from '@/server/http/api';
import { projectPanel } from '@/server/integrations/entity-panel/project';

/**
 * The project panel (UX-09): the sections this person may see for one project, resolved on the server by
 * plan, switch, seat, role and scope. A project the person cannot see is not found.
 */
export const GET = apiRoute<{ key: string }>(async ({ ctx, params }) => projectPanel(ctx, params.key), {
  permission: 'project:read',
});
