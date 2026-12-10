import { withApi } from '@/server/api';
import { getItemLedger } from '@/server/services/ledger-bridge';
import { svc, uuidParams } from '../../../../_lib/route-helpers';

const params = uuidParams('itemId');

/** KitStak Ledger money for an account item: balance, past due, open invoices (Money tab, header line). */
export const GET = withApi({ permission: 'item:read', params }, (ctx) =>
  getItemLedger(svc(ctx), ctx.params.itemId),
);
