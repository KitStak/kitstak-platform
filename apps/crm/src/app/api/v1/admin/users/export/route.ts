import { withApi } from '@/server/api';
import { ForbiddenError } from '@/server/http/errors';
import { exportUsersCsv } from '@/server/services/admin-users';
import { svc } from '../../../_lib/route-helpers';
import { csvResponse } from '../../_csv';

/**
 * The admin directory as a file (DYN-27): the right the directory itself asks for
 * (`GET /api/v1/admin/users`), and the export right on top of it.
 */
export const GET = withApi({ permission: 'member:update', rateLimit: 'heavy' }, async (ctx) => {
  if (!ctx.org.permissions.includes('data:export')) {
    throw new ForbiddenError(undefined, { permission: 'data:export' });
  }
  const { csv, count } = await exportUsersCsv(svc(ctx));
  await ctx.audit({ action: 'data.exported', targetType: 'users', metadata: { rows: count, format: 'csv' } });
  return csvResponse(csv, 'kitstak-users');
});
