/**
 * Connected records list each linked record once (fix F-28). Before, an account listed each
 * contact and deal twice: once under its own column ("Contacts") and once as "Linked here".
 */
import { describe, expect, it } from 'vitest';
import type { LinkedItemDto } from '@/server/services/contracts/dto';
import { connectedGroups } from './connected';

const link = (
  id: string,
  boardName: string,
  columnKey: string,
  direction: LinkedItemDto['direction'],
): LinkedItemDto => ({ id, name: id, boardId: `${boardName}-board`, boardName, columnKey, direction });

describe('connectedGroups', () => {
  it('shows a two way link once, under the column this item holds', () => {
    const groups = connectedGroups([
      link('maya', 'Contacts', 'contacts', 'outgoing'),
      link('maya', 'Contacts', 'account', 'incoming'),
      link('glow-deal', 'Deals', 'account', 'incoming'),
      link('glow-deal', 'Deals', 'deals', 'outgoing'),
    ]);
    expect(
      groups.map(([board, links]) => [board, links.map((entry) => `${entry.id}:${entry.direction}`)]),
    ).toEqual([
      ['Contacts', ['maya:outgoing']],
      ['Deals', ['glow-deal:outgoing']],
    ]);
  });

  it('counts the same object once and preserves distinct records with equal names', () => {
    const a = link('a', 'Deals', 'deals', 'outgoing');
    const b = { ...a, id: 'b' };
    expect(connectedGroups([a, a, b, b])).toEqual([['Deals', [a, b]]]);
  });

  it('keeps a link only another item holds', () => {
    const groups = connectedGroups([link('note', 'Notes', 'account', 'incoming')]);
    expect(groups).toEqual([['Notes', [link('note', 'Notes', 'account', 'incoming')]]]);
    expect(connectedGroups([])).toEqual([]);
  });
});
