/**
 * Which provider talks to the accounting tool, and whether this server is set up to connect one.
 * Tests swap the provider for one pointed at the test company (`setProviderOverride`).
 */
import 'server-only';
import { env } from '@/server/env';
import { parseKey } from './crypto';
import type { AccountingProvider } from './provider';
import { QboProvider } from './providers/qbo';

let override: AccountingProvider | null = null;

/** Tests only: use this provider instead of the one the environment describes. */
export function setProviderOverride(provider: AccountingProvider | null): void {
  override = provider;
}

export interface ServerReadiness {
  readonly ready: boolean;
  /** What whoever runs KitStak still has to add, in plain words. */
  readonly missing: readonly string[];
  readonly environment: 'sandbox' | 'production';
  readonly webhooks: boolean;
}

export function qboReadiness(): ServerReadiness {
  if (override) return { ready: true, missing: [], environment: 'sandbox', webhooks: true };
  const missing: string[] = [];
  if (!env.QBO_CLIENT_ID || !env.QBO_CLIENT_SECRET)
    missing.push('the QuickBooks app keys (QBO_CLIENT_ID and QBO_CLIENT_SECRET)');
  if (!env.QBO_REDIRECT_URI) missing.push('the address QuickBooks sends people back to (QBO_REDIRECT_URI)');
  try {
    parseKey(env.LEDGER_INTEGRATION_KEY);
  } catch {
    missing.push('a key to lock the QuickBooks sign in (LEDGER_INTEGRATION_KEY)');
  }
  return {
    ready: missing.length === 0,
    missing,
    environment: env.QBO_ENVIRONMENT,
    webhooks: Boolean(env.QBO_WEBHOOK_VERIFIER),
  };
}

export function getProvider(id: 'qbo' | 'xero' = 'qbo'): AccountingProvider {
  if (override) return override;
  if (id !== 'qbo') throw new Error('Only QuickBooks Online is offered for now.');
  return new QboProvider({
    clientId: env.QBO_CLIENT_ID ?? '',
    clientSecret: env.QBO_CLIENT_SECRET ?? '',
    redirectUri: env.QBO_REDIRECT_URI ?? '',
    environment: env.QBO_ENVIRONMENT,
  });
}

/** The token key. Tests may run without `LEDGER_INTEGRATION_KEY`; they get a fixed test key. */
export function tokenKey(): Buffer {
  if (override && !env.LEDGER_INTEGRATION_KEY) return Buffer.alloc(32, 7);
  return parseKey(env.LEDGER_INTEGRATION_KEY);
}
