import { withApi } from '@/server/api';
import { createBoard, listBoards } from '@/server/services/boards';
import { createBoardSchema, listBoardsQuerySchema } from '@/server/services/contracts/structure-inputs';
import { created, svc } from '../_lib/route-helpers';

export const GET = withApi(
  {
    directoryWorkspace: true,
    permission: 'board:read',
    platformToken: { level: 'read' },
    query: listBoardsQuerySchema,
  },
  (ctx) => listBoards(svc(ctx), ctx.query),
);

export const POST = withApi(
  { permission: 'board:create', platformToken: { level: 'write' }, body: createBoardSchema },
  async (ctx) => created(await createBoard(svc(ctx), ctx.body)),
);
