/**
 * Links from a Pulse client to its CRM account and its WMS client. Fail soft: when the sibling
 * app is not installed, not licensed, or the record is gone, the link is simply left out.
 */
import 'server-only';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain';
import { getAccounts, warehouseClientIds, type IntegrationAvailability } from '@/server/integrations';
import type { ClientDTO } from '@/lib/types';

export interface SiblingLink {
  readonly app: 'crm' | 'wms';
  readonly label: string;
  /** Path inside the sibling app. The page adds the app's host. */
  readonly path: string;
}

export const clientSiblingLinks = scoped(async function clientSiblingLinks(
  ctx: DomainContext,
  client: Pick<ClientDTO, 'crmAccountItemId' | 'coreCustomerId'>,
  available: IntegrationAvailability,
): Promise<SiblingLink[]> {
  const links: SiblingLink[] = [];
  if (available.crm && client.crmAccountItemId) {
    // Empty when the CRM is away or this person may not see the account: no link.
    const [account] = await getAccounts(ctx, [client.crmAccountItemId], 'read');
    if (account) links.push({ app: 'crm', label: 'Open the CRM account', path: account.path });
  }
  // Only a customer the warehouse has as a client: one only Ledger or CRM made has no WMS page.
  if (available.wms && client.coreCustomerId) {
    const found = await warehouseClientIds(ctx, [client.coreCustomerId]);
    if (found?.has(client.coreCustomerId))
      links.push({ app: 'wms', label: 'Open the WMS client', path: `/clients/${client.coreCustomerId}` });
  }
  return links;
});
