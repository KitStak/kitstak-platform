import { withApi } from '@/server/api';
import { ForbiddenError } from '@/server/http/errors';

/** What the platform API token of this request is and may do here (the MCP server asks at startup). */
export const GET = withApi({ permission: 'org:read', platformToken: { level: 'read' } }, (ctx) => {
  const token = ctx.platformToken;
  if (!token) throw new ForbiddenError('This endpoint answers platform API tokens only');
  const { id, slug, name } = ctx.org.organization;
  return {
    app: 'crm',
    name: token.name ?? null,
    expiresAt: token.expiresAt ?? null,
    scopes: token.scopes,
    org: { id, slug, name },
    user: { id: ctx.user.id, name: ctx.user.name },
    role: ctx.org.role,
    permissions: ctx.org.permissions,
  };
});
