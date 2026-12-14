/**
 * "Connected records" on the item card (fix F-28): each linked record once, grouped by board.
 * A two way connect column stores the link on both items, so an account read both its own
 * "Contacts" link and the contact's "Account" link to it ("Linked here") and listed the contact
 * twice. The link this item holds (outgoing, with its column name) wins over the incoming one.
 */
import type { LinkedItemDto } from '@/server/services/contracts/dto';

export function connectedGroups(
  links: readonly LinkedItemDto[],
): [boardName: string, links: LinkedItemDto[]][] {
  const byItem = new Map<string, LinkedItemDto>();
  for (const link of links) {
    const have = byItem.get(link.id);
    if (!have || (have.direction === 'incoming' && link.direction === 'outgoing')) byItem.set(link.id, link);
  }
  const groups = new Map<string, LinkedItemDto[]>();
  for (const link of links) {
    if (byItem.get(link.id) !== link) continue;
    byItem.delete(link.id);
    const group = groups.get(link.boardName);
    if (group) group.push(link);
    else groups.set(link.boardName, [link]);
  }
  return [...groups.entries()];
}
