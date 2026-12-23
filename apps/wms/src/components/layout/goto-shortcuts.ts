'use client';

/**
 * Two-key "go to" sequences (G then D = Dashboard, G then O = Shipment Orders). Ignored
 * while typing in a field, while a wizard form is dirty, or when a modifier is held.
 */
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { isEditableTarget } from '@/lib/keyboard';
import type { NavItem, NavMenu } from '@/config/nav-config';
import { GOTO_SHORTCUTS, type GotoShortcut } from './help-content';
import { flattenPages } from './search-utils';

/** True when a wizard form has unsaved values. Shortcuts must not navigate away from it. */
export function dirtyWizardOpen(): boolean {
  return typeof document !== 'undefined' && document.querySelector('form[data-dirty="true"]') !== null;
}

export const GOTO_WINDOW_MS = 1200;

/**
 * The go to keys this person has (UX-04): only those whose page is in the menus and account pages the
 * shell already filtered by permission and add-on app. The page search lists the same pages.
 */
export function gotoShortcutsFor(
  menus: readonly NavMenu[],
  extraPages: readonly NavItem[],
): readonly GotoShortcut[] {
  const pages = new Set(flattenPages(menus, extraPages).map((page) => page.href));
  return GOTO_SHORTCUTS.filter((shortcut) => pages.has(shortcut.href));
}

/** Destination for the second key of an armed sequence, or null when the person has no such key. */
export function gotoTarget(key: string, shortcuts: readonly GotoShortcut[]): string | null {
  return shortcuts.find((s) => s.key === key.toLowerCase())?.href ?? null;
}

export function useGotoShortcuts(shortcuts: readonly GotoShortcut[]): void {
  const router = useRouter();
  React.useEffect(() => {
    let armedAt = 0;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditableTarget(event.target) ||
        dirtyWizardOpen()
      )
        return;
      const key = event.key.toLowerCase();
      if (armedAt && event.timeStamp - armedAt <= GOTO_WINDOW_MS) {
        armedAt = 0;
        const href = gotoTarget(key, shortcuts);
        if (href) {
          event.preventDefault();
          router.push(href);
        }
        return;
      }
      armedAt = key === 'g' ? event.timeStamp : 0;
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [router, shortcuts]);
}
