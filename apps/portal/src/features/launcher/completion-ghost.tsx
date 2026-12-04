import type { KeyboardEvent } from 'react';

/**
 * The rest of a past search, in grey, right after the text in the home page box. It sits over the
 * input with the same padding and type, the typed part invisible, so the grey letters line up with
 * the caret. Screen readers hear nothing from it: the input itself is the field.
 */
export function CompletionGhost({ typed, tail }: { readonly typed: string; readonly tail: string }) {
  return (
    <div
      aria-hidden
      data-testid="search-completion"
      className="pointer-events-none absolute inset-0 flex items-center overflow-hidden rounded-full border border-transparent pr-6 pl-14 text-md whitespace-pre"
    >
      <span className="invisible">{typed}</span>
      <span className="text-fg-muted">{tail}</span>
    </div>
  );
}

/** Tab, or → with the caret at the end of the text, takes the completion. Shift+Tab still leaves the box. */
export function acceptsCompletion(event: KeyboardEvent<HTMLInputElement>): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (event.key === 'Tab') return true;
  if (event.key !== 'ArrowRight') return false;
  const input = event.currentTarget;
  return input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
}
