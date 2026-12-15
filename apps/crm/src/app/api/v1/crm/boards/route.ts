import { withApi } from '@/server/api';
import { resolveCrmBoards, resolveCrmBoardsUncached } from '@/server/services/crm-boards';
import { readerUrl, scopedRead } from '@kitstak/db/workspace-reader';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema } from '@/server/db';
import { svc } from '../../_lib/route-helpers';

/** CRM boards the caller can see: one primary per object kind + every deals board. */
export const GET = withApi({ permission: 'board:read' }, (ctx) => {
  const service = svc(ctx);
  const url = readerUrl('crm', process.env);
  if (!url) return resolveCrmBoards(service);
  return scopedRead('crm', service.orgId, url, (client) =>
    resolveCrmBoardsUncached({ ...service, db: drizzle(client, { schema, casing: 'snake_case' }) }),
  );
});
