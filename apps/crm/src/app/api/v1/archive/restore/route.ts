import { withApi } from '@/server/api';
import { trashEntriesSchema } from '@/server/services/admin-contracts';
import { restoreFromArchive } from '@/server/services/admin-archive';
import { svc } from '../../_lib/route-helpers';

export const POST = withApi(
  {
    permission: 'item:write',
    body: trashEntriesSchema,
    audit: {
      action: 'archive.restored',
      metadata: (ctx) => ({ entries: (ctx.data as { done: unknown[] }).done }),
    },
  },
  (ctx) => restoreFromArchive(svc(ctx), ctx.body),
);
