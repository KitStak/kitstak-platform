import { withApi } from '@/server/api';
import { addLedgerBalanceColumn } from '@/server/services/ledger-bridge';
import { svc, uuidParams } from '../../../../../_lib/route-helpers';

const params = uuidParams('itemId');

/** Adds the read only "Balance" column (from KitStak Ledger) to this account's board. */
export const POST = withApi({ permission: 'board:write', params }, (ctx) =>
  addLedgerBalanceColumn(svc(ctx), ctx.params.itemId),
);
