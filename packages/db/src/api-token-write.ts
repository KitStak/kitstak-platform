/**
 * What every app that accepts writes with a platform API token shares (docs/integration/
 * AGENT_WRITE_API.md W5 to W9): telling the token apart, the dry run header, the limits, and the
 * event log line. Token lookup and scopes are in `api-tokens.ts`.
 */
import { recordApiTokenEvent, type ApiTokenApp, type Executor } from './api-tokens';

export const DRY_RUN_HEADER = 'x-kitstak-dry-run';

/** True for `Authorization: Bearer ks_pat_...`, well formed or not. CRM's own tokens are `ks_live_`. */
export function isPlatformBearer(headers: Headers): boolean {
  return /^Bearer\s+ks_pat_/i.test(headers.get('authorization')?.trim() ?? '');
}

/** The header is present and is not plainly "off". Anything unclear is a dry run, so a typo never writes. */
export function wantsDryRun(headers: Headers): boolean {
  const value = headers.get(DRY_RUN_HEADER)?.trim().toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EventIds {
  readonly path: Readonly<Record<string, string>>;
  readonly ids: readonly string[];
}

/** A project or program key, like GLOVE. */
const KEY_RE = /^[A-Z][A-Z0-9]{1,5}$/;

/** Record ids (and project or program keys) the request names or the write returned. Never names, values or other text. */
export function collectIds(params: Readonly<Record<string, unknown>>, data: unknown): EventIds {
  const isKey = (name: string, value: string) =>
    (name === 'key' || name === 'containerKey') && KEY_RE.test(value);
  const madeKey =
    typeof data === 'object' && data !== null && 'key' in data ? { key: (data as { key: unknown }).key } : {};
  const path = Object.fromEntries(
    Object.entries({ ...madeKey, ...params }).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && (UUID_RE.test(entry[1]) || isKey(entry[0], entry[1])),
    ),
  );
  const rows: readonly unknown[] = Array.isArray(data) ? data : [data];
  const returned = [
    ...uuidsOf(rows, 'id'),
    ...uuidsOf([fieldOf(data, 'entry')], 'id'),
    ...uuidsOf(listIn(data, 'entries'), 'id'),
    ...uuidsIn(data, 'createdIds'),
    ...uuidsIn(data, 'createdBuildIds'),
  ];
  // A batch that names its records (cancel these, log output on those) often returns only a count.
  const named = [...uuidsIn(params, 'ids'), ...uuidsOf(listIn(params, 'entries'), 'buildId')];
  return { path, ids: [...new Set([...returned, ...named])] };
}

const isUuidText = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;

function listIn(value: unknown, name: string): readonly unknown[] {
  const list = fieldOf(value, name);
  return Array.isArray(list) ? list : [];
}

const uuidsIn = (value: unknown, name: string): string[] => listIn(value, name).filter(isUuidText);

const uuidsOf = (rows: readonly unknown[], name: string): string[] =>
  rows.map((row) => fieldOf(row, name)).filter(isUuidText);

/** Ids per event row, well under the 4,096 character target limit of `core.api_token_events`. */
const EVENT_IDS = 75;

export interface TokenWriteEvent {
  readonly tokenId: string;
  readonly orgId: string;
  readonly app: ApiTokenApp;
  readonly action: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly dryRun: boolean;
  /** What the write returned. */
  readonly data?: unknown;
  /** Set for a write that was refused or failed. */
  readonly errorCode?: string;
}

/**
 * One line in the token's log per write that was accepted or refused; a large bulk write gets one
 * line per `EVENT_IDS` ids. For a real write, call it with the write's own transaction, so neither
 * exists without the other.
 */
export async function recordTokenWrite(executor: Executor, event: TokenWriteEvent): Promise<void> {
  const { path, ids } = collectIds(event.params, event.data);
  const ok = event.errorCode === undefined;
  // The ids of records a dry run made do not exist after it, so they are only counted.
  const kept = event.dryRun ? [] : ids;
  const parts = Math.max(1, Math.ceil(kept.length / EVENT_IDS));
  for (let part = 0; part < parts; part += 1) {
    await recordApiTokenEvent(executor, {
      tokenId: event.tokenId,
      orgId: event.orgId,
      app: event.app,
      action: event.action,
      ok,
      dryRun: event.dryRun,
      errorCode: event.errorCode ?? null,
      target: {
        ...path,
        ...(ok && { count: ids.length, ids: kept.slice(part * EVENT_IDS, (part + 1) * EVENT_IDS) }),
        ...(parts > 1 && { part: part + 1, parts }),
      },
    });
  }
}

export interface TokenLimit {
  readonly capacity: number;
  readonly refillPerSecond: number;
}

/** W9. `lookup` is per IP, before the database is asked; `write` and `read` are per token. */
export const TOKEN_LIMITS = {
  lookup: { capacity: 1_200, refillPerSecond: 20 },
  write: { capacity: 600, refillPerSecond: 10 },
  read: { capacity: 600, refillPerSecond: 10 },
} as const satisfies Record<string, TokenLimit>;

const MAX_KEYS = 50_000;

/** A token bucket per key, in this process (like every other limit in the apps). */
export class TokenRateLimiter {
  private buckets = new Map<string, { readonly tokens: number; readonly at: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Seconds to wait, or 0 when the cost was taken. */
  take(kind: keyof typeof TOKEN_LIMITS, subject: string, cost = 1): number {
    const { capacity, refillPerSecond } = TOKEN_LIMITS[kind];
    const key = `${kind}:${subject}`;
    const now = this.now();
    const last = this.buckets.get(key);
    const tokens = last
      ? Math.min(capacity, last.tokens + ((now - last.at) / 1000) * refillPerSecond)
      : capacity;
    if (tokens < cost) return Math.max(1, Math.ceil((Math.min(cost, capacity) - tokens) / refillPerSecond));
    // A full map is mostly idle callers; starting over only gives them a fresh burst.
    if (!last && this.buckets.size >= MAX_KEYS) this.buckets = new Map();
    this.buckets.set(key, { tokens: tokens - cost, at: now });
    return 0;
  }
}
