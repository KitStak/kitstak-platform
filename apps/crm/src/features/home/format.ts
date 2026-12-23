/** Pure formatting helpers for the home page (unit-tested). */
import { pluralFor } from '@/lib/plural';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The shared KitStak greeting (same boundaries as Projects and WMS). */
export { greetingFor } from '@kitstak/ui/text';

/** "just now", "5m ago", "3h ago", "2d ago", then a short date. Invalid input → "". */
export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const diff = Math.max(0, now.getTime() - time);
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}d ago`;
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Due label for a YYYY-MM-DD date relative to `today` (also YYYY-MM-DD, local). */
export function formatDueLabel(
  due: string,
  today: string,
): { readonly text: string; readonly tone: 'overdue' | 'today' | 'soon' } {
  const parse = (value: string) => {
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  };
  const dueDate = parse(due);
  const days = Math.round((dueDate.getTime() - parse(today).getTime()) / DAY);
  const short = dueDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (days < 0) return { text: days === -1 ? 'Yesterday' : short, tone: 'overdue' };
  if (days === 0) return { text: 'Today', tone: 'today' };
  if (days === 1) return { text: 'Tomorrow', tone: 'soon' };
  return { text: dueDate.toLocaleDateString(undefined, { weekday: 'short' }), tone: 'soon' };
}

/** Group sizes → percentage widths that always sum to 100 (empty input → []). */
export function proportions(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total === 0) return counts.map(() => 0);
  const raw = counts.map((value) => (Math.max(0, value) / total) * 100);
  const rounded = raw.map((value) => Math.round(value * 10) / 10);
  const drift = Math.round((100 - rounded.reduce((sum, value) => sum + value, 0)) * 10) / 10;
  const largest = rounded.indexOf(Math.max(...rounded));
  return rounded.map((value, index) => (index === largest ? Math.round((value + drift) * 10) / 10 : value));
}

/** Simple English plural for item terminology ("Deal" → "Deals", "Activity" → "Activities"). */
export function pluralize(word: string, count: number): string {
  return pluralFor(word, count);
}

interface TemplateOffer {
  readonly name: string;
  readonly kind: string;
  readonly category: string;
}

/** Templates worth offering: not the blank board, and not a board the org already has. */
export function unusedTemplates<T extends TemplateOffer>(
  templates: readonly T[],
  boards: readonly { readonly name: string; readonly kind: string }[],
): T[] {
  const names = new Set(boards.map((board) => board.name.trim().toLowerCase()));
  const kinds = new Set(boards.map((board) => board.kind).filter((kind) => kind !== 'custom'));
  return templates.filter(
    (template) =>
      template.category !== 'blank' &&
      !kinds.has(template.kind) &&
      !names.has(template.name.trim().toLowerCase()),
  );
}

/**
 * Templates the home rail offers. Only an org with no boards yet gets them: once a board exists,
 * Home is a place to work, and New board still opens the template center.
 */
export function homeTemplateOffers<T extends TemplateOffer>(
  templates: readonly T[],
  boards: readonly { readonly name: string; readonly kind: string }[],
): T[] {
  if (boards.length > 0) return [];
  return unusedTemplates(templates, boards);
}

/** Groups drawn on a recent card's bar: only groups that hold something, with their widths. */
export function barSegments<T extends { readonly count: number }>(
  groups: readonly T[],
): { readonly group: T; readonly width: number }[] {
  const filled = groups.filter((group) => group.count > 0);
  const widths = proportions(filled.map((group) => group.count));
  return filled.map((group, index) => ({ group, width: widths[index] ?? 0 }));
}

/**
 * Whether "My work due this week" is drawn. An empty list collapses when the updates feed has
 * something to show. It stays, as the one empty note, when the main column would otherwise be blank.
 */
export function showWorkSection(input: {
  readonly loading: boolean;
  readonly error: boolean;
  readonly workCount: number;
  readonly updateCount: number;
}): boolean {
  if (input.loading || input.error || input.workCount > 0) return true;
  return input.updateCount === 0;
}

const CELEBRATED_KEY = 'kitstak.crm.setup-celebrated';

/**
 * The "All set" line shows once per viewer and browser, the first time the guide is complete.
 * Returns true only that first time, and remembers it. Blocked storage shows it, as the WMS
 * guide does (it cannot be remembered).
 */
export function claimCelebration(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  viewerId: string,
): boolean {
  if (!storage) return true;
  const key = `${CELEBRATED_KEY}.${viewerId}`;
  try {
    if (storage.getItem(key)) return false;
    storage.setItem(key, '1');
  } catch {
    // Storage is blocked: the line cannot be remembered, so it is shown.
  }
  return true;
}

/** Home address that opens the setup guide on purpose (Help > Setup guide). */
export const GUIDE_PARAM = 'guide';

/**
 * What the setup card draws. Opened from Help (`requested`), the guide always shows: a complete
 * one as the finished checklist. On a normal visit a complete guide shows "All set" once, then
 * nothing, and a dismissed guide shows nothing.
 */
export function guideMode(input: {
  readonly visible: boolean;
  readonly allDone: boolean;
  readonly celebrate: boolean;
  readonly requested: boolean;
}): 'hidden' | 'celebrate' | 'finished' | 'checklist' {
  if (input.requested) return input.allDone ? 'finished' : 'checklist';
  if (!input.visible) return 'hidden';
  if (input.allDone) return input.celebrate ? 'celebrate' : 'hidden';
  return 'checklist';
}

/** How many cards of at least `minWidth` fit side by side in `width` with `gap` between them. */
export function columnsThatFit(width: number, minWidth: number, gap: number): number {
  if (!Number.isFinite(width) || width <= 0 || minWidth <= 0) return 1;
  return Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
}

/**
 * What Home's "New board" does. A board lives in a workspace, so with none the button must not
 * wait for one forever (T-26): a person who may create a workspace gets that dialog, everyone
 * else is told who to ask. `wait` is only the short moment while the workspace list loads.
 */
export type NewBoardMode = 'open' | 'wait' | 'create_workspace' | 'ask_admin';

export function newBoardMode(input: {
  readonly workspaceId: string | null;
  readonly workspacesLoaded: boolean;
  readonly canCreateWorkspace: boolean;
}): NewBoardMode {
  if (input.workspaceId) return 'open';
  if (!input.workspacesLoaded) return 'wait';
  return input.canCreateWorkspace ? 'create_workspace' : 'ask_admin';
}

/** Shown wherever a person needs a workspace they may not create. */
export const ASK_ADMIN_FOR_WORKSPACE = 'Ask an owner or admin to set up the workspace.';
