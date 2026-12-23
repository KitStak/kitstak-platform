/**
 * Keyboard shortcuts by right (SPEC 6, UX-04). The shortcut sheet and the key handler both read
 * this, so a key a person may not use is neither listed nor answered. Go to keys come from
 * src/lib/nav.ts, the same list the top nav and the command palette show. Pure module.
 */
import { navFor } from '@/lib/nav';
import type { LedgerRight } from '@/lib/permissions';

export interface ShortcutItem {
  readonly keys: readonly string[];
  readonly label: string;
}

export interface ShortcutGroup {
  readonly title: string;
  readonly items: readonly ShortcutItem[];
}

/** The `n` key opens a new invoice, for the people who may write one. */
export function newInvoiceKeyFor(rights: readonly LedgerRight[]): boolean {
  return rights.includes('invoice:write');
}

/** Every shortcut this person may use, grouped the way the sheet shows them. A group with nothing in it is left out. */
export function shortcutGroupsFor(rights: readonly LedgerRight[]): readonly ShortcutGroup[] {
  const anywhere: ShortcutItem[] = [
    { keys: ['mod', 'K'], label: 'Search and commands' },
    { keys: ['/'], label: 'Search' },
    ...(newInvoiceKeyFor(rights) ? [{ keys: ['N'], label: 'New invoice' }] : []),
    { keys: ['?'], label: 'Show keyboard shortcuts' },
  ];
  const goTo: ShortcutItem[] = navFor(rights).flatMap((entry) =>
    entry.chord ? [{ keys: ['G', entry.chord], label: entry.label }] : [],
  );
  return [
    { title: 'Anywhere', items: anywhere },
    ...(goTo.length > 0 ? [{ title: 'Go to', items: goTo }] : []),
  ];
}
