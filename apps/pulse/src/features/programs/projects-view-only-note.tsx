/**
 * The note a program screen shows while Projects is view only (CR-4, F-127): the Programs list,
 * one program's page and a job's program block. What came in from Projects still shows, read
 * only, with no Track in Pulse or Sync now. Plain markup, so server and client pages both use it.
 */
import { Eye } from 'lucide-react';
import { cn } from '@/components/ui/cn';

const WORDS = {
  list: 'Your programs and what already came in from Projects still show here. Nothing new syncs and no program can be tracked until Projects is active again.',
  program:
    'This program and what already came in from Projects still show here. Nothing new syncs until Projects is active again.',
  job: 'What already came in from this program still shows on this job. Nothing new syncs until Projects is active again.',
} as const;

export function ProjectsViewOnlyNote({
  where,
  className,
}: {
  /** Which screen it sits on, for the second sentence. */
  readonly where: keyof typeof WORDS;
  readonly className?: string;
}) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-xl border border-border-subtle bg-panel px-4 py-3 text-sm text-fg-secondary',
        className,
      )}
      data-testid="programs-view-only"
    >
      <Eye aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
      <span>Projects is view only on your plan right now. {WORDS[where]}</span>
    </p>
  );
}
