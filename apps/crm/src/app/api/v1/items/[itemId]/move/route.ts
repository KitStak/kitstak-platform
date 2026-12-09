import { withApi } from '@/server/api';
import { moveItemSchema, type MoveItemInput } from '@/server/services/contracts/item-inputs';
import { moveItem } from '@/server/services/items';
import { svc, uuidParams } from '../../../_lib/route-helpers';

/** Another board drops the values its columns do not match, so a token moves only within the board. */
const refuse = (body: unknown): string | null =>
  (body as MoveItemInput).boardId
    ? 'A platform API token can move a record to another group, not to another board.'
    : null;

export const POST = withApi(
  {
    permission: 'item:write',
    platformToken: { level: 'write', refuse },
    params: uuidParams('itemId'),
    body: moveItemSchema,
  },
  (ctx) => moveItem(svc(ctx), ctx.params.itemId, ctx.body),
);
