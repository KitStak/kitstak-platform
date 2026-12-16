import { apiRoute } from '@/server/http/api';
import { unreadCount } from '@/server/domain';

export const GET = apiRoute(async ({ ctx }) => ({ count: await unreadCount(ctx) }), {
  permission: 'core.org.read',
  cors: true,
});
