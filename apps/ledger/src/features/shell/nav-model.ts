'use client';
/**
 * What the navigation surfaces share: the entries a person may see (from src/lib/nav.ts, the one
 * list behind the top nav, the phone menu and the command palette) and how badge counts read.
 */
import { useMemo } from 'react';
import { navFor, type BadgeKey, type NavEntry } from '@/lib/nav';
import { useShell, type ShellBadges } from './shell-context';

const BADGE_WORDS: Readonly<Record<BadgeKey, (count: number) => string>> = {
  overdue: (count) => (count === 1 ? '1 invoice overdue' : `${count} invoices overdue`),
  billsWaiting: (count) => (count === 1 ? '1 bill waiting for you' : `${count} bills waiting for you`),
  expensesWaiting: (count) =>
    count === 1 ? '1 expense waiting for you' : `${count} expenses waiting for you`,
  unmatched: (count) => (count === 1 ? '1 bank line to match' : `${count} bank lines to match`),
};

export function badgeFor(entry: NavEntry, badges: ShellBadges | undefined): number {
  return entry.badge ? (badges?.[entry.badge] ?? 0) : 0;
}

/**
 * Words a screen reader hears after a live count ("3", then "bank lines to match"). The link keeps
 * its visible text as its name, so the name a person sees is the name a voice user says.
 */
export function badgeWords(entry: NavEntry, badge: number): string | undefined {
  return badge > 0 && entry.badge ? BADGE_WORDS[entry.badge](badge).replace(/^\d+ /, '') : undefined;
}

/** The signed in person's entries, split the way every surface shows them: main links and the More group. */
export function useNavGroups(): {
  readonly main: readonly NavEntry[];
  readonly more: readonly NavEntry[];
  readonly badges: ShellBadges | undefined;
} {
  const { rights, badges } = useShell();
  return useMemo(() => {
    const entries = navFor(rights);
    return {
      main: entries.filter((entry) => entry.group === 'main'),
      more: entries.filter((entry) => entry.group === 'more'),
      badges,
    };
  }, [rights, badges]);
}
