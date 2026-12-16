import { apiRoute } from '@/server/http/api';
import { str } from '@/server/http/params';
import { listLinkableCustomers } from '@/server/domain';

/** `?q=`: the workspace's live shared customers a new client can link to, each with the Pulse client that already does (fix list F-29). Needs the right to manage jobs and clients. */
export const GET = apiRoute(
  async ({ ctx, searchParams }) =>
    listLinkableCustomers(ctx, (str(searchParams, 'q') ?? '').slice(0, 200) || null),
  { permission: 'job:manage' },
);
