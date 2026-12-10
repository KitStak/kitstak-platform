/**
 * Environment configuration. Every variable is prefixed KITSTAK_MCP_ so the server never
 * picks up an app's DATABASE_URL (which is a read-write connection) by accident.
 */

export interface Config {
  /** Postgres connection string for the read-only role (see sql/readonly-role.sql). */
  readonly databaseUrl: string;
  /** Organization slug or uuid: the one org (and its WMS warehouse) this server reads. */
  readonly org: string;
  /** Optional client codes to narrow every tool to; empty means all clients of the org. */
  readonly clientCodes: readonly string[];
  /** Default row limit for list tools (hard cap 200). */
  readonly defaultLimit: number;
  /** Include private/shareable CRM boards, closed workspaces and private projects. */
  readonly includePrivate: boolean;
  /** Escape hatch for local testing only: run even if the role can write. */
  readonly allowWriteRole: boolean;
  /** Platform API token (Portal, Settings, API tokens). Unset: no write tools. */
  readonly apiToken: string | null;
  /** Where the apps run. The token is sent to these and nowhere else. */
  readonly crmUrl: string;
  readonly projectsUrl: string;
  readonly pulseUrl: string;
  readonly crewUrl: string;
  readonly ledgerUrl: string;
}

const DEFAULT_CRM_URL = 'https://crm.kitstak.app';
const DEFAULT_PROJECTS_URL = 'https://projects.kitstak.app';
const DEFAULT_PULSE_URL = 'https://pulse.kitstak.app';
const DEFAULT_CREW_URL = 'https://crew.kitstak.app';
const DEFAULT_LEDGER_URL = 'https://ledger.kitstak.app';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An app address as a bare origin. https only, except for this computer. */
export function appOrigin(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a full address, like ${DEFAULT_CRM_URL}.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    throw new Error(`${name} must start with https://.`);
  }
  return url.origin;
}

function apiTokenOf(value: string | undefined): string | null {
  const token = value?.trim();
  if (!token) return null;
  // Never quote the value: startup errors end up in logs.
  if (!/^ks_pat_[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error('KITSTAK_MCP_API_TOKEN is not a KitStak API token (ks_pat_...).');
  return token;
}

export const MAX_LIMIT = 200;

type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env = process.env): Config {
  const databaseUrl = env.KITSTAK_MCP_DATABASE_URL?.trim();
  const org = env.KITSTAK_MCP_ORG?.trim();
  const missing = [!databaseUrl && 'KITSTAK_MCP_DATABASE_URL', !org && 'KITSTAK_MCP_ORG'].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}. See .env.example.`);
  }
  const clientCodes = (env.KITSTAK_MCP_CLIENTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const limit = Number(env.KITSTAK_MCP_DEFAULT_LIMIT);
  const defaultLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : 50;
  return {
    databaseUrl: databaseUrl!,
    org: org!,
    clientCodes,
    defaultLimit,
    includePrivate: env.KITSTAK_MCP_INCLUDE_PRIVATE === '1',
    allowWriteRole: env.KITSTAK_MCP_ALLOW_WRITE_ROLE === '1',
    apiToken: apiTokenOf(env.KITSTAK_MCP_API_TOKEN),
    crmUrl: appOrigin('KITSTAK_CRM_URL', env.KITSTAK_CRM_URL?.trim() || DEFAULT_CRM_URL),
    projectsUrl: appOrigin('KITSTAK_PROJECTS_URL', env.KITSTAK_PROJECTS_URL?.trim() || DEFAULT_PROJECTS_URL),
    pulseUrl: appOrigin('KITSTAK_PULSE_URL', env.KITSTAK_PULSE_URL?.trim() || DEFAULT_PULSE_URL),
    crewUrl: appOrigin('KITSTAK_CREW_URL', env.KITSTAK_CREW_URL?.trim() || DEFAULT_CREW_URL),
    ledgerUrl: appOrigin('KITSTAK_LEDGER_URL', env.KITSTAK_LEDGER_URL?.trim() || DEFAULT_LEDGER_URL),
  };
}
