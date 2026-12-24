'use client';
/**
 * Keyboard focus after a dialog or a side panel closes. Kept apart from dialog.tsx so an app with its
 * own dialog design (the WMS, the Portal) takes the rule without the shared dialog's look.
 */
import { useRef, useState } from 'react';

/** What a dialog remembers about the control that opened it, to find it again on close. */
export interface Opener {
  readonly element: HTMLElement;
  readonly id: string;
  readonly testId: string | null;
  /** The first word of its name ("Delete"), to find a control of the same kind nearby. */
  readonly verb: string | null;
  /** The button of the menu the opener sat in: a menu row is gone once the menu closes. */
  readonly menuButton: HTMLElement | null;
  /** The opener's parents, nearest first, for when the opener itself is gone (its row was deleted). */
  readonly parents: readonly HTMLElement[];
}

const TABBABLE =
  'a[href], button:not(:disabled), input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** On screen, enabled and not inside something hidden from the keyboard. */
function usable(element: HTMLElement | null | undefined): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  if (element.matches(':disabled') || element.closest('[inert], [aria-hidden="true"]')) return false;
  return element.getClientRects().length > 0;
}

export function rememberOpener(active: Element | null): Opener | null {
  if (!(active instanceof HTMLElement) || active === document.body || active.id === 'main-content')
    return null;
  const menu = active.closest('[role="menu"]');
  const menuButtonId = menu?.getAttribute('aria-labelledby');
  const parents: HTMLElement[] = [];
  for (let node = active.parentElement; node && node !== document.body; node = node.parentElement)
    parents.push(node);
  return {
    element: active,
    id: active.id,
    testId: active.getAttribute('data-testid'),
    verb:
      (active.getAttribute('aria-label') ?? active.textContent ?? '').trim().split(/\s+/)[0]?.toLowerCase() ||
      null,
    menuButton: menuButtonId ? document.getElementById(menuButtonId) : null,
    parents,
  };
}

/**
 * Where keyboard focus goes when a dialog closes: the control that opened it, or the same control
 * drawn again (same id or test id), or the menu button it came from. When it is gone for good (the
 * row it sat on was deleted), the first control left in its nearest parent that is still on the
 * page, and at the end the page content itself.
 */
export function returnFocusTarget(opener: Opener | null): HTMLElement | null {
  if (!opener) return null;
  if (usable(opener.element)) return opener.element;
  const byId = opener.id ? document.getElementById(opener.id) : null;
  if (usable(byId)) return byId;
  if (opener.testId) {
    const same = [
      ...document.querySelectorAll<HTMLElement>(`[data-testid="${CSS.escape(opener.testId)}"]`),
    ].find(usable);
    if (same) return same;
  }
  if (usable(opener.menuButton)) return opener.menuButton;
  // The same kind of control on the next row: "work-delete-2026-11-12" finds "work-delete-2026-11-11".
  const family = opener.testId?.replace(/-(\d{4}-\d{2}-\d{2}|[0-9a-f-]{8,}|\d+)$/i, '') ?? null;
  const sameKind = (element: HTMLElement): boolean =>
    family !== null && family !== opener.testId
      ? (element.getAttribute('data-testid') ?? '').startsWith(`${family}-`)
      : opener.verb !== null &&
        (element.getAttribute('aria-label') ?? element.textContent ?? '')
          .trim()
          .toLowerCase()
          .startsWith(opener.verb);
  for (const parent of opener.parents) {
    if (!parent.isConnected) continue;
    if (parent.id === 'main-content') return parent;
    const inside = [...parent.querySelectorAll<HTMLElement>(TABBABLE)].filter(usable);
    const near = inside.find(sameKind) ?? inside[0];
    if (near) return near;
  }
  return document.getElementById('main-content');
}

/** Renders nothing. Its first render runs before React moves focus to an `autoFocus` field inside. */
function OpenerProbe({ onFirstRender }: { readonly onFirstRender: () => void }) {
  useState(onFirstRender);
  return null;
}

/**
 * Keyboard focus goes back to the control that opened a dialog or panel when it closes, by Escape,
 * Cancel, the Close button or a save. Radix only does this for a `DialogTrigger`, and only when
 * nothing inside took focus first: most dialogs here open from state and have an `autoFocus`
 * field, and focus fell to the top of the page. The opener is read while the dialog first renders,
 * before any field inside is focused. Spread `onOpenAutoFocus` and `onCloseAutoFocus` onto the
 * Radix content and render `probe` inside it.
 */
export function useReturnFocus(
  handlers: {
    onOpenAutoFocus?: (event: Event) => void;
    onCloseAutoFocus?: (event: Event) => void;
    /** Runs right before the opener gets focus back, for example to keep its tooltip closed. */
    onReturn?: (target: HTMLElement) => void;
  } = {},
) {
  const opener = useRef<Opener | null>(null);
  return {
    probe: (
      <OpenerProbe
        onFirstRender={() => {
          if (typeof document !== 'undefined') opener.current = rememberOpener(document.activeElement);
        }}
      />
    ),
    onOpenAutoFocus: (event: Event) => {
      handlers.onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      handlers.onCloseAutoFocus?.(event);
      const remembered = opener.current;
      opener.current = null;
      if (event.defaultPrevented) return;
      const target = returnFocusTarget(remembered);
      if (!target) return;
      event.preventDefault();
      handlers.onReturn?.(target);
      target.focus({ preventScroll: target.id === 'main-content' });
    },
  };
}
