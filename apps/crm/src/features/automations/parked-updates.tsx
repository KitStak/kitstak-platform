import { ParkedDeliveries } from '@kitstak/ui/parked-deliveries';
import { inviteOrigin } from '@/server/auth/invite-origin';
import { getPageOrgMembership } from '@/server/auth/session';
import { isOrgAdmin, serviceContext } from '@/server/services/context';
import { parkedForCrm } from '@/server/services/parked';

/** Server part of the Integrations tab: updates that did not reach the CRM. Owners and admins only. */
export async function ParkedUpdates({ orgSlug }: { readonly orgSlug: string }) {
  const result = await getPageOrgMembership(orgSlug);
  if (!result) return null;
  const ctx = serviceContext({ org: result.membership, user: result.session.user });
  if (!isOrgAdmin(ctx)) return null;
  return <ParkedDeliveries app="CRM" parked={await parkedForCrm(ctx)} portalUrl={inviteOrigin()} />;
}
