/**
 * Which crumbs a page draws (docs/design/UI-NOISE.md rule 1): records and nested pages keep a
 * trail to their parent list; pages the navigation or a tab strip links to draw none.
 */
import { DASHBOARD_ITEM, HEADER_ITEMS, NAV_MENUS, USER_MENU_ITEMS } from './nav-config';
import { PAGE_TAB_GROUP_KEYS, PAGE_TAB_GROUPS } from './page-tabs';
import type { Crumb } from './route-registry';

/** Screen name of every page the navigation or a tab strip links to. */
const NAV_LABELS: ReadonlyMap<string, string> = new Map(
  [
    // Later entries win: the nav label of a page beats its tab label.
    ...PAGE_TAB_GROUP_KEYS.flatMap((key) => PAGE_TAB_GROUPS[key]),
    ...HEADER_ITEMS,
    ...USER_MENU_ITEMS,
    ...NAV_MENUS.flatMap((menu) => [
      ...menu.columns.flatMap((column) => column.items),
      ...(menu.footer ? [menu.footer] : []),
    ]),
    DASHBOARD_ITEM,
  ].map((page) => [page.href, page.label] as const),
);

const HOME: Crumb = { label: 'Home', href: DASHBOARD_ITEM.href };

/** True for a page with its own nav item or route tab. */
export function isNavPage(pathname: string | null): boolean {
  return pathname !== null && NAV_LABELS.has(pathname.replace(/(.)\/+$/, '$1'));
}

/** The closest page above `pathname` in the address that the navigation links to, else Home. */
export function nearestNavPage(pathname: string): Crumb {
  const segments = pathname.split('/').filter(Boolean);
  for (let length = segments.length - 1; length > 0; length -= 1) {
    const href = `/${segments.slice(0, length).join('/')}`;
    const label = NAV_LABELS.get(href);
    if (label) return { label, href };
  }
  return HOME;
}

/**
 * Crumbs to draw: section names without a page ("Fulfillment") are dropped. Empty on a nav page. A
 * nested page without a linked parent still gets one way back: its section list, or Home.
 */
export function trailFor(items: readonly Crumb[], pathname: string | null): readonly Crumb[] {
  if (isNavPage(pathname)) return [];
  const current = items[items.length - 1];
  const parents = items.slice(0, -1).filter((crumb) => Boolean(crumb.href));
  if (parents.length === 0 && pathname !== null) parents.push(nearestNavPage(pathname));
  if (parents.length === 0) return [];
  return current ? [...parents, current] : parents;
}
