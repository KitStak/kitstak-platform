import { withApi } from '@/server/api';
import { listArchive } from '@/server/services/admin-archive';
import { svc } from '../_lib/route-helpers';

/** Archived boards, groups and items visible to the caller. */
export const GET = withApi({ permission: 'board:read' }, (ctx) => listArchive(svc(ctx)));
