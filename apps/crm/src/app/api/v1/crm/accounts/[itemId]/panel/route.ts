import { withApi } from '@/server/api';
import { accountPanel } from '@/server/services/entity-panel/account';
import { svc, uuidParams } from '../../../../_lib/route-helpers';

/** The account panel (UX-09): a section from each app that knows the account, resolved on the server per person. */
export const GET = withApi({ permission: 'item:read', params: uuidParams('itemId') }, (ctx) =>
  accountPanel(svc(ctx), ctx.org!.organization.slug, ctx.params.itemId),
);
