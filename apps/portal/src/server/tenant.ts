import { cache } from 'react';
import { bindOrg, requestOrg } from '@kitstak/db/request-pool';

// React isolates this object per server render. Route handlers and actions use runRequest.
const renderScope = cache((): { orgId?: string } => ({}));
export function portalOrg() {
  return requestOrg(() => renderScope().orgId);
}
export function bindPortalOrg(orgId: string) {
  bindOrg(orgId);
  const scope = renderScope();
  if (scope.orgId && scope.orgId !== orgId) throw new Error('Unexpected organization change during render');
  scope.orgId = orgId;
}
