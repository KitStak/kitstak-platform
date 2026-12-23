import { apiRoute } from '@/server/http/api';
import { customerPanel } from '@/server/integrations/entity-panel/customer';

/**
 * The customer panel (UX-09): the sections this person may see for one customer, resolved on the server by
 * plan, switch, seat, role and scope. A customer of another organization is not found.
 */
export const GET = apiRoute<{ id: string }>(async ({ ctx, params }) => customerPanel(ctx, params.id), {
  permission: 'core.org.read',
});
