/**
 * The integration catalog in groups, so a fact that is true of most cards (Beta) is said once on
 * the group and not on each card (docs/design/UI-NOISE.md). Pure.
 */
import type { CatalogCard } from '@/server/repositories/channels';

type GroupCard = Pick<CatalogCard, 'key' | 'availability' | 'connected' | 'hasLiveApi' | 'liveVerified'>;

/** KitStak's own sandbox and the manual carrier call no carrier API, so they cannot be unverified. */
const NO_API_KEYS: readonly string[] = ['kitstaks-sandbox', 'custom-carrier'];

/** Beta: marked so in the catalog, or a live adapter no account here has proved yet. */
export function isBetaCard(card: GroupCard): boolean {
  return (
    card.availability === 'beta' || (card.hasLiveApi && !card.liveVerified && !NO_API_KEYS.includes(card.key))
  );
}

export type CatalogGroupKey = 'connected' | 'ready' | 'beta' | 'soon';

export interface CatalogGroup<T> {
  readonly key: CatalogGroupKey;
  readonly title: string;
  readonly note?: string;
  readonly cards: readonly T[];
}

const GROUPS: readonly Omit<CatalogGroup<never>, 'cards'>[] = [
  { key: 'connected', title: 'Connected' },
  { key: 'ready', title: 'Ready to connect' },
  { key: 'beta', title: 'Beta', note: 'Not proven with a live account in this workspace yet.' },
  { key: 'soon', title: 'Coming soon' },
];

function groupOf(card: GroupCard): CatalogGroupKey {
  if (card.connected > 0) return 'connected';
  if (card.availability === 'coming-soon') return 'soon';
  return isBetaCard(card) ? 'beta' : 'ready';
}

/** Connected first, then what can be connected, then what is coming. Empty groups are left out. */
export function catalogGroups<T extends GroupCard>(cards: readonly T[]): CatalogGroup<T>[] {
  return GROUPS.map((group) => ({
    ...group,
    cards: cards.filter((card) => groupOf(card) === group.key),
  })).filter((group) => group.cards.length > 0);
}
