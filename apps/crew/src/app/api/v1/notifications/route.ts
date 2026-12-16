/** GET /api/v1/notifications: the signed in user's own notices, rendered for them, and the unread count. */
import { listMyNotices } from '@/server/domain/notices';
import { apiRoute } from '@/server/http/api';

export const dynamic = 'force-dynamic';

export const GET = apiRoute(async ({ ctx }) => listMyNotices(ctx, { limit: 20 }), {
  permission: 'membership',
});
