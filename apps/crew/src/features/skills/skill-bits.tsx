'use client';
/**
 * Small shared pieces of the skills screens (docs/crew/SPEC.md 4.10): the card status chip (Good, Ending
 * soon, Expired, each with an icon and a word, never color alone), the skill level pips, the level picker
 * menu and the card copy link.
 */
import { AlertTriangle, BadgeCheck, Check, ChevronDown, FileText, ShieldX } from 'lucide-react';
import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type BadgeTone,
} from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { CERT_STATUS_LABELS, levelLabel, monthDay, SKILL_LEVELS, type CertStatus } from '@/lib/certs';
import { formatDate } from '@/lib/dates';

export const STATUS_TONE: Readonly<Record<CertStatus, BadgeTone>> = {
  good: 'success',
  ending: 'warning',
  expired: 'danger',
};
const STATUS_ICON = { good: BadgeCheck, ending: AlertTriangle, expired: ShieldX } as const;

/** "Good, ends Dec 10" as a chip. Short: just the word and the day. */
export function CertChip({
  status,
  expiresOn,
  short = false,
  className,
}: {
  readonly status: CertStatus;
  readonly expiresOn: string | null;
  readonly short?: boolean;
  readonly className?: string;
}) {
  const Icon = STATUS_ICON[status];
  const day = expiresOn ? (short ? monthDay(expiresOn) : formatDate(expiresOn)) : null;
  const text =
    status === 'good'
      ? day
        ? `${short ? '' : 'Good, ends '}${day}`
        : 'Good, never ends'
      : status === 'ending'
        ? `${short ? 'Ends' : 'Ending soon,'} ${day}`
        : `${short ? 'Ended' : 'Expired'} ${day}`;
  return (
    <Badge
      tone={STATUS_TONE[status]}
      icon={<Icon aria-hidden className="size-3.5" />}
      className={className}
      title={`${CERT_STATUS_LABELS[status]}${expiresOn ? `, last good day ${formatDate(expiresOn)}` : ''}`}
    >
      {text.trim()}
    </Badge>
  );
}

/** Three pips filled up to the level, then the level in words. */
export function LevelPips({
  level,
  withLabel = true,
  className,
}: {
  readonly level: number;
  readonly withLabel?: boolean;
  readonly className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)} title={levelLabel(level)}>
      <span aria-hidden className="inline-flex gap-0.5">
        {[1, 2, 3].map((step) => (
          <span
            key={step}
            className={cn(
              'size-2 rounded-full',
              level >= step
                ? 'bg-primary'
                : level === 0 && step === 1
                  ? 'border border-primary bg-transparent'
                  : 'bg-border-strong/60',
            )}
          />
        ))}
      </span>
      {withLabel ? (
        <span className="text-xs text-fg">{levelLabel(level)}</span>
      ) : (
        <span className="sr-only">{levelLabel(level)}</span>
      )}
    </span>
  );
}

/** A menu to pick a level (or take the skill off). */
export function LevelMenu({
  level,
  label,
  disabled,
  onPick,
  testId,
}: {
  readonly level: number | null;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPick: (level: number | null) => void;
  readonly testId?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={label}
        className="inline-flex min-h-8 w-full items-center justify-between gap-1 rounded-md px-1.5 py-1 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default disabled:hover:bg-transparent"
        data-testid={testId}
      >
        {level === null ? (
          <span className="text-xs text-fg-muted">Not trained</span>
        ) : (
          <LevelPips level={level} />
        )}
        {!disabled ? <ChevronDown aria-hidden className="size-3.5 shrink-0 text-icon" /> : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52">
        {SKILL_LEVELS.map((value) => (
          <DropdownMenuItem
            key={value}
            onSelect={() => onPick(value)}
            icon={level === value ? <Check aria-hidden className="size-4" /> : <span className="size-4" />}
            description={
              value === 0
                ? 'Learning, needs someone with them'
                : value === 1
                  ? 'Does it alone'
                  : value === 2
                    ? 'Fast and right every time'
                    : 'Can teach it to others'
            }
          >
            {value}. {levelLabel(value)}
          </DropdownMenuItem>
        ))}
        {level !== null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="danger" onSelect={() => onPick(null)}>
              Take this skill off
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Opens the card copy in a new tab (the server checks access on every read). */
export function CardLink({ url, name }: { readonly url: string; readonly name?: string | null }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener"
      className="inline-flex items-center gap-1 text-xs font-medium text-fg-link hover:underline"
      data-testid="card-link"
    >
      <FileText aria-hidden className="size-3.5" />
      {name ? 'Card copy' : 'Card copy'}
    </a>
  );
}
