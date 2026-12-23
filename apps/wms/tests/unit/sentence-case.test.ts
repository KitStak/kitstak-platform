/**
 * UX-03: what the WMS calls its pages is written in sentence case, like every other KitStak app.
 * This covers every label a person finds a page by: the top menus, the column headings, the user
 * and header menus, and the group names of the global search.
 */
import { describe, expect, it } from 'vitest';
import { DASHBOARD_ITEM, HEADER_ITEMS, NAV_MENUS, USER_MENU_ITEMS, type NavItem } from '@/config/nav-config';
import { SEARCH_PROVIDERS } from '@/server/search/registry';

/** Words that keep their capitals anywhere in a label: short forms and product names. */
const KEEPS_CAPITALS = new Set(['3PL', 'ATP', 'SKU', 'LP', 'PO', 'VAS', 'Excel', '(ATP)']);

/** The words of a label that break sentence case: a capital after the first word. */
function titleCaseWords(label: string): string[] {
  return label
    .split(/\s+/)
    .slice(1)
    .filter((word) => /^[^a-z]*[A-Z]/.test(word) && !KEEPS_CAPITALS.has(word));
}

const items = (list: readonly NavItem[]) => list.map((item) => item.label);
const navLabels = [
  DASHBOARD_ITEM.label,
  ...NAV_MENUS.flatMap((menu) => [
    menu.label,
    ...(menu.footer ? [menu.footer.label] : []),
    ...menu.columns.flatMap((column) => [column.heading, ...items(column.items)]),
  ]),
  ...items(USER_MENU_ITEMS),
  ...items(HEADER_ITEMS),
];

describe('sentence case', () => {
  it('reads the labels it checks', () => {
    expect(navLabels.length).toBeGreaterThan(100);
    expect(titleCaseWords('Purchase Orders')).toEqual(['Orders']);
    expect(titleCaseWords('Count SKU details')).toEqual([]);
  });

  it('holds for every navigation label and column heading', () => {
    const broken = navLabels.filter((label) => titleCaseWords(label).length > 0);
    expect(broken).toEqual([]);
  });

  it('starts every navigation label with a capital or a digit', () => {
    expect(navLabels.filter((label) => !/^[A-Z0-9]/.test(label))).toEqual([]);
  });

  it('holds for the group names of the global search', () => {
    const names = SEARCH_PROVIDERS.flatMap((provider) => [provider.label, provider.singular]).filter(
      (name): name is string => typeof name === 'string',
    );
    expect(names.filter((label) => titleCaseWords(label).length > 0)).toEqual([]);
  });
});
