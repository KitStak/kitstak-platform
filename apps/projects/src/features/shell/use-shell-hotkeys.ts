'use client';
/**
 * Global shortcuts: c (new task, also from the task drawer), mod+k (palette), / (filter the current view like Linear and Jira;
 * the palette on pages without a view search), ? (help), [ (sidebar), mod+z (undo the
 * last change that showed an Undo toast), g then h/m/i/s/p/g/d/a/t (go to), g r (Programs) and
 * g f (Floor today).
 */
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

import { isEditableTarget, useHotkey } from '@/lib/hooks/use-hotkeys';
import { shortcut } from './navigation';
import { toast } from '@/components/ui';
import { takeEarlyKeys } from '@/features/command/early-keys';
import { PALETTE_INPUT, QUICK_ADD_INPUT, catchTypeAhead } from '@/features/command/type-ahead';
import { overlayIsOpen, startLetterKeyGuard } from '@/features/task/task-keys';
import { requestTaskQuickAdd, useQuickAddPlaces } from './quick-add-doors';
import { useShellStore } from './store';

export function useShellHotkeys(): void {
  const router = useRouter();
  const store = useShellStore;
  // Read through a ref so the shortcut sees the lists once they load.
  const places = useQuickAddPlaces();
  const canAddTask = useRef(places.task);
  useEffect(() => {
    canAddTask.current = places.task;
  }, [places.task]);
  useHotkey(
    'mod+k',
    () => {
      const state = store.getState();
      if (state.paletteOpen) state.closePalette();
      else {
        // Letters typed before the palette input has focus land in it, never on the page.
        catchTypeAhead(PALETTE_INPUT);
        state.openPalette();
      }
    },
    { allowInInputs: true, allowInDialogs: true },
  );
  useHotkey('/', () => {
    // List, Board, Table and the other project views own a "Search tasks" field (also Ctrl/Cmd+F).
    // Hand '/' to it so it filters the view in place; elsewhere it opens the palette.
    if (document.querySelector('[data-testid="view-toolbar"]')) {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'f',
          ctrlKey: true,
          metaKey: false,
          bubbles: true,
          cancelable: true,
        }),
      );
      return;
    }
    catchTypeAhead(PALETTE_INPUT);
    store.getState().openPalette();
  });
  // c works everywhere, the task drawer included (like Linear): only another dialog, menu or the
  // palette (or one that closed in the last moment) keeps it. What is typed right after it goes
  // into the new task's name, never to drawer shortcuts like i (assign) or t (due today).
  useHotkey(
    'c',
    (event) => {
      // A capital C (Caps Lock) is text, not the shortcut. Only an open dialog, menu or palette
      // keeps c; right after Esc closed one, c still means "new task" (ignoring it let the next
      // letters of the name fall through to page shortcuts and lost the first letter).
      if (event.key !== 'c' || overlayIsOpen()) return;
      event.preventDefault();
      // No project to add to: say so, and leave the next letters to the page.
      requestTaskQuickAdd(
        canAddTask.current,
        () => {
          catchTypeAhead(QUICK_ADD_INPUT);
          store.getState().openQuickAdd();
        },
        toast.info,
      );
    },
    { allowInDialogs: true, preventDefault: false },
  );
  useHotkey('?', () => store.getState().openShortcuts());
  useHotkey('[', () => store.getState().toggleSidebar());
  // Undo anywhere, not only from the toast. Text fields keep their own Ctrl/Cmd+Z.
  useHotkey(
    'mod+z',
    () => {
      if (!toast.undoLast())
        toast.info('Nothing to undo', 'Changes you can take back show an Undo button when you make them.');
    },
    { allowInDialogs: true },
  );

  const pendingG = useRef<number | null>(null);
  useEffect(() => {
    startLetterKeyGuard();
    // `c` pressed while the page was still loading: open quick add now, with what came after it.
    const early = takeEarlyKeys();
    if (early !== null) {
      catchTypeAhead(QUICK_ADD_INPUT, early);
      // Let the rest of the page finish hydrating before the modal hides it from screen readers.
      // Deliberately not asked of quick-add-doors.ts: this runs before the project list has loaded,
      // when the answer is still yes. The form's project picker then says there is none to add to.
      const openNow = () => useShellStore.getState().openQuickAdd();
      // Not cancelled on cleanup: the keys were already taken, so the open must still happen.
      if (typeof window.requestIdleCallback === 'function')
        window.requestIdleCallback(openNow, { timeout: 600 });
      else window.setTimeout(openNow, 100);
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      const key = event.key.toLowerCase();
      if (pendingG.current !== null) {
        window.clearTimeout(pendingG.current);
        pendingG.current = null;
        const target = shortcut(key);
        if (target) {
          event.preventDefault();
          router.push(target);
        }
        return;
      }
      if (key === 'g') pendingG.current = window.setTimeout(() => (pendingG.current = null), 900);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [router]);
}
