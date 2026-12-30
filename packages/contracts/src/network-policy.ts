/**
 * The network allow list of the CRM (admin center, Security): how it is stored, how an address is
 * matched and how the address of a caller is read. The CRM enforces it on its own pages and API.
 * Every other app that shows CRM data asks the same rule through `@kitstak/db/crm-viewer` (F-258).
 * Pure, and safe on client and server.
 */

export interface NetworkPolicy {
  readonly enabled: boolean;
  readonly rules: readonly string[];
}

type JsonObject = Record<string, unknown>;

const objectOf = (value: unknown): JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};

/** The most rules the CRM saves. A longer list was not written by it and names no address. */
const MOST_RULES = 100;

/** The allow list out of the raw `core.organization.metadata` (a JSON string). */
export function readNetworkPolicy(raw: string | null | undefined): NetworkPolicy {
  let root: unknown = null;
  try {
    root = raw ? JSON.parse(raw) : null;
  } catch {
    // Not JSON: no settings were ever saved in it.
  }
  const settings = objectOf(objectOf(objectOf(root).kitstak).settings);
  const list = settings.ipAllowList;
  const valid =
    Array.isArray(list) && list.length <= MOST_RULES && list.every((rule) => typeof rule === 'string');
  return { enabled: settings.ipAllowListEnabled === true, rules: valid ? (list as string[]) : [] };
}

/**
 * May a caller at this address see CRM data? An unknown address (no proxy header) is refused in
 * production and allowed outside it, so a local server stays usable.
 */
export function networkAllows(policy: NetworkPolicy, ip: string | null): boolean {
  if (!policy.enabled) return true;
  if (!ip && process.env.NODE_ENV !== 'production') return true;
  return ipAllowed(ip, policy.rules);
}

function parseIpv4(value: string): bigint | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  let out = BigInt(0);
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = (out << BigInt(8)) | BigInt(n);
  }
  return out;
}

function parseIpv6(value: string): bigint | null {
  let input = value.toLowerCase();
  // IPv4-mapped / embedded tail (::ffff:1.2.3.4)
  const v4Tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(input);
  if (v4Tail?.[1]) {
    const v4 = parseIpv4(v4Tail[1]);
    if (v4 === null) return null;
    const hi = Number((v4 >> BigInt(16)) & BigInt(0xffff)).toString(16);
    const lo = Number(v4 & BigInt(0xffff)).toString(16);
    input = `${input.slice(0, input.length - v4Tail[1].length)}${hi}:${lo}`;
  }
  const halves = input.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  let out = BigInt(0);
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    out = (out << BigInt(16)) | BigInt(parseInt(group, 16));
  }
  return out;
}

interface ParsedIp {
  readonly version: 4 | 6;
  readonly value: bigint;
}

/** Parses an address, unwrapping IPv4-mapped IPv6 (`::ffff:a.b.c.d`) to IPv4. */
export function parseIp(raw: string): ParsedIp | null {
  const value = raw
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  const v4 = parseIpv4(value);
  if (v4 !== null) return { version: 4, value: v4 };
  const v6 = parseIpv6(value);
  if (v6 === null) return null;
  if (v6 >> BigInt(32) === BigInt(0xffff)) return { version: 4, value: v6 & BigInt(0xffffffff) };
  return { version: 6, value: v6 };
}

export interface ParsedRule {
  readonly version: 4 | 6;
  readonly network: bigint;
  readonly prefix: number;
}

export function parseIpRule(raw: string): ParsedRule | null {
  const [address, prefixText] = raw.trim().split('/');
  if (!address) return null;
  const ip = parseIp(address);
  if (!ip) return null;
  const bits = ip.version === 4 ? 32 : 128;
  const prefix = prefixText === undefined ? bits : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const mask =
    prefix === 0 ? BigInt(0) : ((BigInt(1) << BigInt(prefix)) - BigInt(1)) << BigInt(bits - prefix);
  return { version: ip.version, network: ip.value & mask, prefix };
}

export function ipMatchesRule(ip: string, rule: string): boolean {
  const address = parseIp(ip);
  const parsed = parseIpRule(rule);
  if (!address || !parsed || address.version !== parsed.version) return false;
  const bits = parsed.version === 4 ? 32 : 128;
  const mask =
    parsed.prefix === 0
      ? BigInt(0)
      : ((BigInt(1) << BigInt(parsed.prefix)) - BigInt(1)) << BigInt(bits - parsed.prefix);
  return (address.value & mask) === parsed.network;
}

export function ipAllowed(ip: string | null, rules: readonly string[]): boolean {
  if (!ip) return false;
  return rules.some((rule) => ipMatchesRule(ip, rule));
}

/** Rules that are syntactically valid; used to report bad entries back to the admin. */
export function invalidIpRules(rules: readonly string[]): string[] {
  return rules.filter((rule) => parseIpRule(rule) === null);
}

/** Number of trusted reverse proxies in front of the app (`TRUSTED_PROXY_HOPS`, default 1). */
export function trustedProxyHops(source: Readonly<Record<string, string | undefined>> = process.env): number {
  const parsed = Number.parseInt(source.TRUSTED_PROXY_HOPS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 10 ? parsed : 1;
}

/**
 * Client IP resolved against the trusted-proxy chain. Each trusted proxy appends the address it
 * received the connection from to `x-forwarded-for`, so only the right-most `hops` entries are
 * trustworthy and the client is the entry just left of them (`list[length - hops]`). Leftmost
 * entries are client-controlled and are never used on their own, which defeats spoofing an
 * allowed address with `X-Forwarded-For: <allowed ip>` behind a proxy. `hops = 0` means no proxy
 * is trusted: forwarding headers are ignored and the IP is unknown (null).
 */
export function clientIp(headers: Headers, hops: number = trustedProxyHops()): string | null {
  if (hops <= 0) return null;
  const forwarded = headers.get('x-forwarded-for');
  if (!forwarded) return null;
  const chain = forwarded
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (chain.length === 0) return null;
  const candidate = chain[Math.max(0, chain.length - hops)];
  return candidate ? candidate.slice(0, 64) : null;
}
