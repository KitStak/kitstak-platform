'use client';
/** Pieces every answer card under the home page box shares: the action button look, the money colour, the thumbs. */
import { useState } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { cn } from '@/components/ui';
import { sendAskFeedback } from './use-ask';

export const ACTION_CLASS = cn(
  'inline-flex h-9 items-center gap-1.5 rounded-full border border-border-default bg-panel px-4 text-sm font-medium text-fg',
  'transition-colors duration-[var(--duration-fast)] hover:border-border-strong hover:bg-hover',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus pointer-coarse:h-11',
);

/** Red for a loss, the plain text colour otherwise: colour says only what the minus sign already says. */
export function tone(cents: number): string {
  return cents < 0 ? 'text-danger-text' : 'text-fg';
}

/** Thumbs under an answer. One press, then a word of thanks in its place. */
export function Thumbs({ logId }: { readonly logId: string }) {
  const [sent, setSent] = useState<boolean | null>(null);
  const send = (helpful: boolean) => {
    setSent(helpful);
    sendAskFeedback(logId, helpful);
  };
  if (sent !== null) {
    return (
      <span role="status" className="text-xs text-fg-muted">
        {sent ? 'Thanks.' : 'Thanks. This one is noted for a fix.'}
      </span>
    );
  }
  const button =
    'flex size-8 items-center justify-center rounded-full text-icon transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:size-11';
  return (
    <span className="flex items-center gap-1">
      <span className="mr-1 text-xs text-fg-muted">Right answer?</span>
      <button
        type="button"
        aria-label="Yes, this answer is right"
        data-testid="ask-thumb-up"
        onClick={() => send(true)}
        className={button}
      >
        <ThumbsUp aria-hidden className="size-4" />
      </button>
      <button
        type="button"
        aria-label="No, this answer is wrong"
        data-testid="ask-thumb-down"
        onClick={() => send(false)}
        className={button}
      >
        <ThumbsDown aria-hidden className="size-4" />
      </button>
    </span>
  );
}
