import { z } from 'zod';
import { withApi } from '@/server/api';
import { streamRevalidator } from '@/server/realtime/revalidate';
import { createBoardEventStream } from '@/server/realtime/sse';
import { requireBoard } from '@/server/services/access';
import { svc } from '../../../_lib/route-helpers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * EventSource-friendly variant (org id in the path; EventSource cannot send headers). Server-Sent Events for one board (`?boardId=`) plus the caller's notifications.
 * Events are invalidation hints only; clients refetch through the API.
 */
export const GET = withApi(
  { permission: 'board:read', query: z.object({ boardId: z.uuid().optional() }) },
  async (ctx) => {
    const service = svc(ctx);
    const boardId = ctx.query.boardId;
    if (boardId) await requireBoard(service, boardId, 'read');
    return createBoardEventStream({
      orgId: service.orgId,
      userId: ctx.user.id,
      boardId: ctx.query.boardId ?? null,
      signal: ctx.request.signal,
      revalidate: streamRevalidator({
        headers: ctx.request.headers,
        orgId: service.orgId,
        userId: ctx.user.id,
        permission: 'board:read',
        stillVisible: async (fresh) => {
          if (boardId) await requireBoard(fresh, boardId, 'read');
        },
      }),
    });
  },
);
