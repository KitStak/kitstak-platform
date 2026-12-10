'use client';
import { useEffect, useState } from 'react';
import { cn } from '@/components/ui';

/** How long each hint stays before the next one fades in. */
const HINT_MS = 4_000;
/** The fade out, matched to the CSS transition below. */
const FADE_MS = 250;

/**
 * The placeholder of the home page search box: one example at a time, fading to the next every
 * few seconds (lib/search-hints.ts writes them). The example is the exact text to type; the "Try:"
 * in front is drawn fainter so it does not read as part of it. It sits over the empty box and goes away as soon
 * as the person types. Screen readers skip it: the box's label says what the box does. With
 * reduced motion the text changes without the fade.
 */
export function SearchHint({
  hints,
  hidden,
}: {
  readonly hints: readonly string[];
  readonly hidden: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(true);

  useEffect(() => {
    if (hints.length < 2 || hidden) return;
    let swap: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      setShown(false);
      swap = setTimeout(() => {
        setIndex((current) => (current + 1) % hints.length);
        setShown(true);
      }, FADE_MS);
    }, HINT_MS);
    return () => {
      clearInterval(timer);
      if (swap) clearTimeout(swap);
    };
  }, [hints.length, hidden]);

  if (hidden || hints.length === 0) return null;
  return (
    <span
      aria-hidden
      data-testid="search-hint"
      className={cn(
        'pointer-events-none absolute inset-y-0 right-6 left-14 flex items-center overflow-hidden text-md text-fg-muted',
        'transition-[opacity,transform] duration-[250ms] ease-out motion-reduce:transition-none',
        shown ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0',
      )}
    >
      <span className="truncate">
        <span className="opacity-60">Try: </span>
        {hints[index % hints.length]}
      </span>
    </span>
  );
}
