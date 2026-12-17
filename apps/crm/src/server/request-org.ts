import { cache } from 'react';
import { bindOrg, requestOrg } from '@kitstak/db/request-pool';

// React shares this object within one server render. Actions and routes use runRequest.
const rendered = cache((): { orgId?: string } => ({}));
export function currentOrg() {
  return requestOrg(() => rendered().orgId);
}
export function selectOrg(orgId: string) {
  bindOrg(orgId);
  if (requestOrg()) return;
  const slot = rendered();
  if (!orgId || (slot.orgId && slot.orgId !== orgId)) throw new Error('Unexpected render workspace change');
  slot.orgId = orgId;
}
