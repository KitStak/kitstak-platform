import 'server-only';
import { logActivity } from '../activity';
import { integration } from '@kitstak/capabilities/registry';
import { requestOrder } from '@kitstak/db/order-requests';
import { orgSiblingLevel } from '@/server/entitlements';
import { db } from '@/server/db';
import { invalid } from '@/server/errors';
import { requireContainer } from './builds';
import type { DomainContext } from '../_shared';
export async function requestWork(ctx: DomainContext, key: string, taskId: string) {
  const { project } = await requireContainer(ctx, key, 'build:plan');
  const customerId = project.crmCustomerId;
  if (
    !customerId ||
    (await orgSiblingLevel(ctx.orgId, ...integration('projects.workorders.request', 'write'))) !== 'full'
  )
    throw invalid('Link a customer and check WMS access first.');
  const req = await db.transaction(async (tx) => {
    const row = await requestOrder(tx, {
      orgId: ctx.orgId,
      userId: ctx.userId,
      source: 'build',
      sourceId: taskId,
      customerId,
      containerId: project.id,
    });
    if (row?.issued) {
      await logActivity(tx, ctx, {
        verb: 'build.work_order_requested',
        entityType: 'task',
        entityId: taskId,
        taskId,
        projectId: project.id,
        after: { customerId },
      });
    }
    return row;
  });
  if (!req) throw invalid('Check the remaining quantity, linked customer and existing requests.');
  return {
    path: req.target_id
      ? '/work-orders/' + req.target_id
      : '/work-orders?create=1&orderRequest=' + req.id + '&clientId=' + customerId,
  };
}
