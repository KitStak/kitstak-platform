'use client';

import * as React from 'react';

/**
 * Focusing a pre-filled field (Tab or click) selects its whole value, so typing replaces the
 * default instead of appending to it (Kit quantity 1 + "130" gave 1130; "Pick & Pack fee" +
 * "Rush" gave "Pick & Pack feeRush", F-94). The mouseup that ends the focusing click would drop
 * the selection, so it re-selects and is cancelled; later clicks in the focused field place the
 * caret as usual. `when` limits it to some values (e.g. only a suggested default, not a name the
 * user typed).
 */
export function useSelectAllOnFocus(when?: (value: string) => boolean) {
  const focusingClick = React.useRef(false);
  const applies = (el: HTMLInputElement) => !when || when(el.value);
  return {
    onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => {
      focusingClick.current = document.activeElement !== e.currentTarget;
    },
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      if (applies(e.currentTarget)) e.currentTarget.select();
    },
    onMouseUp: (e: React.MouseEvent<HTMLInputElement>) => {
      if (!focusingClick.current) return;
      focusingClick.current = false;
      if (!applies(e.currentTarget)) return;
      e.preventDefault();
      e.currentTarget.select();
    },
  };
}
