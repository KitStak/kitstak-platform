'use client';

/**
 * One question before half finished work is dropped (UX-01). While `dirty`, a reload or a closed
 * tab gets the browser's own prompt, a link inside the app asks first, and `leave` asks for a
 * Cancel button or for closing a dialog (`useGuardedDialog`). The browser's Back button is not covered: the app router gives no way to stop it.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ConfirmDialog } from './dialog';

/** Same-origin, same-tab navigation target of a click, or null when the click should pass through. */
export function interceptableHref(
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>,
  anchor: HTMLAnchorElement | null,
  origin: string,
  current: string,
): string | null {
  if (!anchor || event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  if (anchor.target && anchor.target !== '_self') return null;
  if (anchor.hasAttribute('download')) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const next = `${url.pathname}${url.search}`;
  return next === current ? null : `${next}${url.hash}`;
}

export interface UnsavedChanges {
  /** Render this once on the page: the question. */
  readonly guard: ReactNode;
  /**
   * Go to a page, or do what drops the work, asking first when there are unsaved changes. For a
   * Cancel button.
   */
  readonly leave: (to: string | (() => void)) => void;
  /** The question is open. For a page that draws its own, with a way to save. */
  readonly asking: boolean;
  /** Answers it: keep editing. */
  readonly stay: () => void;
  /** Answers it: go, without saving. */
  readonly discard: () => void;
}

/** `navigate` is the app router's `push`. */
export function useUnsavedChanges(dirty: boolean, navigate: (href: string) => void): UnsavedChanges {
  const [pending, setPending] = useState<{ readonly to: string | (() => void) } | null>(null);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      const href = interceptableHref(
        event,
        anchor,
        window.location.origin,
        `${window.location.pathname}${window.location.search}`,
      );
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      setPending({ to: href });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  const go = useCallback(
    (to: string | (() => void)) => (typeof to === 'string' ? navigate(to) : to()),
    [navigate],
  );
  const leave = useCallback(
    (to: string | (() => void)) => {
      if (dirty) setPending({ to });
      else go(to);
    },
    [dirty, go],
  );
  const stay = useCallback(() => setPending(null), []);
  const discard = () => {
    setPending(null);
    if (pending) go(pending.to);
  };

  return {
    leave,
    asking: pending !== null,
    stay,
    discard,
    guard: (
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => (open ? undefined : stay())}
        destructive
        title="Leave without saving?"
        description="Your changes haven’t been saved and will be lost."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={discard}
      />
    ),
  };
}

export interface GuardedDialog extends UnsavedChanges {
  /** For the dialog: Escape, a click outside and its close button ask first. */
  readonly onOpenChange: (open: boolean) => void;
  /** For the form's Cancel button: the same question. */
  readonly cancel: () => void;
  /** For the form inside, through `useReportUnsaved`. */
  readonly onUnsaved: (unsaved: boolean) => void;
}

/**
 * The same question for a form in a dialog. The dialog opens and closes outside its form, so the
 * form reports its unsaved changes (`useReportUnsaved`). Render `guard` beside the dialog. After a
 * save, close with your own `onOpenChange`: that never asks.
 */
export function useGuardedDialog(
  onOpenChange: (open: boolean) => void,
  navigate: (href: string) => void,
): GuardedDialog {
  const [unsaved, setUnsaved] = useState(false);
  const changes = useUnsavedChanges(unsaved, navigate);
  const cancel = () => changes.leave(() => onOpenChange(false));
  return {
    ...changes,
    cancel,
    onOpenChange: (open) => (open ? onOpenChange(true) : cancel()),
    onUnsaved: setUnsaved,
  };
}

/** Tells the dialog around this form whether it has unsaved changes, for as long as it is shown. */
export function useReportUnsaved(onUnsaved: (unsaved: boolean) => void, unsaved: boolean): void {
  useEffect(() => {
    onUnsaved(unsaved);
    return () => onUnsaved(false);
  }, [onUnsaved, unsaved]);
}
