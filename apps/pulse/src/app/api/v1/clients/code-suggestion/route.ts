import { apiRoute } from '@/server/http/api';
import { str } from '@/server/http/params';
import { suggestClientCode } from '@/server/domain';

/** `?name=`: the code a new client with that name would get, free in Pulse and among the shared customers (fix list F-29). Needs the right to manage jobs and clients. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) => suggestClientCode(ctx, (str(searchParams, 'name') ?? '').slice(0, 200)),
  { permission: 'job:manage' },
);
