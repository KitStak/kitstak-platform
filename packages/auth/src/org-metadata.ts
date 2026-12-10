/**
 * Organization metadata helpers, pure and safe on client and server.
 *
 * `core.organization.metadata` is a JSON string. KitStak keeps its private org settings (security
 * policy) and each member's preferences under the `kitstak` key. The guard that applies these to
 * the Better Auth organization endpoints is `./org-metadata-guard.ts`.
 */
/** Key under which KitStak keeps its private org settings and member preferences. */
export const KITSTAK_METADATA_KEY = 'kitstak';

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The metadata string as an object; `{}` when empty, not JSON or not an object. */
export function parseMetadataJson(raw: string | null | undefined): JsonObject {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function withoutKitstak(value: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== KITSTAK_METADATA_KEY));
}

function redactMetadataValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const root = parseMetadataJson(value);
    if (!(KITSTAK_METADATA_KEY in root)) return value;
    return JSON.stringify(withoutKitstak(root));
  }
  if (isObject(value) && KITSTAK_METADATA_KEY in value) return withoutKitstak(value);
  return value;
}

/**
 * Deep copy of an auth API payload with the private `kitstak` section removed from every
 * `metadata` field (string or parsed object), so organization endpoints never expose security
 * policy or other members' preferences.
 */
export function redactOrgMetadata<T>(payload: T, depth = 0): T {
  if (depth > 6 || payload === null || typeof payload !== 'object') return payload;
  if (payload instanceof Date) return payload;
  if (Array.isArray(payload)) return payload.map((entry) => redactOrgMetadata(entry, depth + 1)) as T;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(payload as JsonObject)) {
    out[key] = key === 'metadata' ? redactMetadataValue(value) : redactOrgMetadata(value, depth + 1);
  }
  return out as T;
}

/** True when a metadata write would touch the private `kitstak` section. */
export function metadataTouchesKitstak(metadata: unknown): boolean {
  if (typeof metadata === 'string') return KITSTAK_METADATA_KEY in parseMetadataJson(metadata);
  return isObject(metadata) && KITSTAK_METADATA_KEY in metadata;
}
