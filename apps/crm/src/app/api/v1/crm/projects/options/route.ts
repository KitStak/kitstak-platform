import { z } from 'zod';
import { orgAppAccess } from '@/server/entitlements';
import { withApi } from '@/server/api';
import { getProjectOptions } from '@/server/services/projects-bridge';
import { svc } from '../../../_lib/route-helpers';

/** Projects the caller can add tasks to (+ statuses) and the org's people, for the create-task dialog. */
export const GET = withApi(
  { permission: 'item:read', query: z.object({ q: z.string().max(200).optional() }) },
  async (ctx) => {
    const service = svc(ctx);
    // ADR-017 applies to the explicit picker only. Embedded cards still discover availability.
    if ((await orgAppAccess(service.orgId, 'projects')) === 'locked') {
      return Response.json(
        {
          ok: false,
          error: {
            code: 'entitlement.missing',
            module: 'projects',
            message: 'Projects is not in your plan.',
          },
        },
        { status: 402, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return getProjectOptions(service, ctx.query.q);
  },
);
