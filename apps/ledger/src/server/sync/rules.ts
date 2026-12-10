/**
 * Pure rules of the sync (docs/ledger/SPEC.md 8.5, 8.6), unit tested in `rules.test.ts`:
 *   - request ids: sha256(org, local type, local id, local version), so a retry after a timeout
 *     asks for the same thing and QuickBooks answers with the first result;
 *   - the hash of what Ledger owns (stable JSON, bigints as text);
 *   - the retry schedule: 1, 5, 15 and 60 minutes, then every 6 hours; the 8th failure parks;
 *   - the webhook signature (HMAC SHA-256 of the raw body with the verifier token, base64);
 *   - the totals check per remote account.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** QuickBooks takes request ids of up to 50 characters: the first 50 hex characters of the sha256. */
export const REQUEST_ID_LENGTH = 50;

export function requestIdFor(
  orgId: string,
  localType: string,
  localId: string,
  version: number,
  part = '',
): string {
  return createHash('sha256')
    .update([orgId, localType, localId, String(version), part].join('|'))
    .digest('hex')
    .slice(0, REQUEST_ID_LENGTH);
}

/** JSON with sorted keys and bigints as text, so equal data always hashes the same. */
export function stableJson(value: unknown): string {
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

export function hashOf(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

/** Minutes to wait after the nth failure (1 based). */
const DELAYS_MINUTES = [1, 5, 15, 60] as const;
export const SIX_HOURS_MINUTES = 360;
/** The 8th failure parks the row with its error in plain words. */
export const PARK_AFTER_FAILURES = 8;
/** A claimed row is someone's for 5 minutes. */
export const LEASE_MINUTES = 5;

export type RetryStep = { readonly park: true } | { readonly park: false; readonly delayMinutes: number };

export function afterFailure(failures: number): RetryStep {
  if (failures >= PARK_AFTER_FAILURES) return { park: true };
  return { park: false, delayMinutes: DELAYS_MINUTES[failures - 1] ?? SIX_HOURS_MINUTES };
}

/** Intuit signs each webhook body with the app's verifier token: base64 HMAC SHA-256 in `intuit-signature`. */
export function webhookSignature(body: string, verifier: string): string {
  return createHmac('sha256', verifier).update(body, 'utf8').digest('base64');
}

export function verifyWebhook(
  body: string,
  signature: string | null,
  verifier: string | null | undefined,
): boolean {
  if (!verifier || !signature) return false;
  const expected = Buffer.from(webhookSignature(body, verifier));
  const given = Buffer.from(signature.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface ParityRow {
  readonly remoteId: string;
  readonly name: string;
  readonly ledgerCents: bigint;
  readonly remoteCents: bigint;
  readonly differenceCents: bigint;
  /** Ledger accounts mapped to it. */
  readonly ledgerAccountIds: readonly string[];
}

export interface ParityResult {
  readonly matches: boolean;
  readonly compared: number;
  readonly rows: readonly ParityRow[];
  readonly differences: readonly ParityRow[];
}

/**
 * Compares each mapped account's movement (debits positive). Ledger accounts mapped to one remote
 * account are added together (Customer credits sit in Accounts Receivable in QuickBooks). An
 * account only one side moved still counts.
 */
export function compareParity(input: {
  readonly ledger: readonly { readonly accountId: string; readonly netCents: bigint }[];
  readonly remote: readonly { readonly id: string; readonly name: string; readonly netCents: bigint }[];
  /** Ledger account id to remote account id. */
  readonly mapping: ReadonlyMap<string, string>;
  /** Remote accounts left out (retained earnings, which QuickBooks works out itself). */
  readonly skipRemoteIds?: ReadonlySet<string>;
}): ParityResult {
  const skip = input.skipRemoteIds ?? new Set<string>();
  const mapped = new Set(input.mapping.values());
  const sums = new Map<string, { ledger: bigint; remote: bigint; name: string; ids: string[] }>();
  const slot = (id: string, name = id) => {
    let found = sums.get(id);
    if (!found) {
      found = { ledger: BigInt(0), remote: BigInt(0), name, ids: [] };
      sums.set(id, found);
    }
    return found;
  };
  for (const [ledgerId, remoteId] of input.mapping)
    if (!skip.has(remoteId)) slot(remoteId).ids.push(ledgerId);
  for (const row of input.ledger) {
    const remoteId = input.mapping.get(row.accountId);
    if (!remoteId || skip.has(remoteId)) continue;
    slot(remoteId).ledger += row.netCents;
  }
  for (const row of input.remote) {
    if (!mapped.has(row.id) || skip.has(row.id)) continue;
    const found = slot(row.id, row.name);
    found.name = row.name;
    found.remote += row.netCents;
  }
  const rows = [...sums.entries()]
    .map(([remoteId, v]) => ({
      remoteId,
      name: v.name,
      ledgerCents: v.ledger,
      remoteCents: v.remote,
      differenceCents: v.ledger - v.remote,
      ledgerAccountIds: v.ids,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const differences = rows.filter((row) => row.differenceCents !== BigInt(0));
  return { matches: differences.length === 0, compared: rows.length, rows, differences };
}

const INSTANT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/**
 * A moment from Postgres text (`2026-12-02 10:21:47.461-06`, what `timestamptz::text` gives) or ISO
 * 8601, as a Date. Null when it is not a moment. A time without a zone is read as UTC.
 */
export function parseInstant(text: string | null | undefined): Date | null {
  const match = INSTANT.exec((text ?? '').trim());
  if (!match) return null;
  const zone = match[3]
    ? match[3].toUpperCase() === 'Z'
      ? 'Z'
      : /^[+-]\d{2}$/.test(match[3])
        ? `${match[3]}:00`
        : match[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')
    : 'Z';
  const time = match[2]!.length === 5 ? `${match[2]}:00` : match[2]!;
  const date = new Date(`${match[1]}T${time}${zone}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** ISO 8601 in UTC to the whole second, rounded down (`2026-12-02T16:21:47Z`): what a change feed is asked from. */
export function isoSeconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

export interface ChangeWindow {
  /** Where to read the change feed from, ISO 8601. */
  readonly since: string;
  /** Set when the cursor was older than the feed keeps: changes before `since` were not read. */
  readonly missedBefore: string | null;
}

/** An hour inside the provider's limit, so a clock running ahead on either side never tips it over. */
const WINDOW_MARGIN_MS = 3_600_000;

/**
 * Where the change feed is read from: the last read (else when the mapping was saved), never older
 * than the feed keeps (QuickBooks: 30 days). Older than that is cut to the limit and reported, because
 * changes made there before it can only be found by sending those months again.
 */
export function changeWindow(
  cursor: string | null,
  fallback: string | null,
  now: Date,
  keepsDays: number,
): ChangeWindow {
  const from = parseInstant(cursor) ?? parseInstant(fallback) ?? now;
  const earliest = new Date(now.getTime() - keepsDays * 86_400_000 + WINDOW_MARGIN_MS);
  if (from.getTime() < earliest.getTime())
    return { since: isoSeconds(earliest), missedBefore: isoSeconds(earliest) };
  return { since: isoSeconds(from), missedBefore: null };
}
