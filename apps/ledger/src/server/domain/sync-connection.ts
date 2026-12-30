/**
 * Connect, map, pause, disconnect and start fresh (docs/ledger/SPEC.md 8.2, 8.5 "Re sync").
 *
 * OAuth: `startConnect` signs a state (workspace, person, nonce, ten minutes) with the auth secret;
 * the route keeps the nonce in an http only cookie, and `finishConnect` checks all three before it
 * trades the code for tokens. Tokens are sealed with AES-256-GCM and never leave the server.
 *
 * Reconnecting the same company resumes: mappings and remote ids stay. Connecting a different
 * company is refused and kept aside until the owner types that company's name to "Start fresh with
 * this company", which clears the remote ids for QuickBooks.
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { env } from '@/server/env';
import { conflict, DomainError, forbidden, invalid } from '@/server/errors';
import { open, seal } from '@/server/sync/crypto';
import { isSyncError } from '@/server/sync/errors';
import type { AccountingProvider } from '@/server/sync/provider';
import { getProvider, qboReadiness, tokenKey } from '@/server/sync/registry';
import { TAX_MODES, type TaxMode, type Tokens } from '@/server/sync/types';
import { requireRight } from './access';
import { logActivity } from './activity';
import { loadConnection, openConnection, PROVIDER, sealTokens, writeExternalRef } from './sync-core';
import { queueRange } from './sync-resend';
import type { DomainContext } from './_shared';

const STATE_TTL_MS = 10 * 60_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const sign = (body: string): string =>
  createHmac('sha256', `${env.BETTER_AUTH_SECRET}:ledger-qbo-state`).update(body).digest('base64url');

export interface OAuthStart {
  readonly url: string;
  readonly nonce: string;
}

/** The QuickBooks sign in address for this workspace and person. */
export const startConnect = scoped(async function startConnect(
  ctx: DomainContext,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<OAuthStart> {
  await requireRight(ctx, 'sync:manage');
  const readiness = qboReadiness();
  if (!readiness.ready)
    throw conflict(
      `This server is not set up to connect QuickBooks yet. Whoever runs KitStak adds ${readiness.missing.join(', ')}.`,
    );
  const nonce = randomBytes(18).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ o: ctx.orgId, u: ctx.userId, n: nonce, e: Date.now() + STATE_TTL_MS }),
  ).toString('base64url');
  return { url: provider.authorizeUrl(`${body}.${sign(body)}`), nonce };
});

/** Reads a signed state. Throws a plain error when it is forged, old, or for someone else. */
export function readState(
  state: string,
  nonce: string | null,
  who: { readonly orgId: string; readonly userId: string },
): void {
  const [body, mac] = state.split('.');
  if (!body || !mac) throw invalid('The QuickBooks answer was not complete. Start connecting again.');
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    throw forbidden('The QuickBooks answer did not come from this sign in. Start connecting again.');
  const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
    o?: string;
    u?: string;
    n?: string;
    e?: number;
  };
  if (typeof data.e !== 'number' || data.e < Date.now())
    throw invalid('That took too long. Start connecting again.');
  if (!nonce || data.n !== nonce)
    throw forbidden(
      'The QuickBooks answer came to a different browser. Start connecting again from this one.',
    );
  if (data.o !== who.orgId || data.u !== who.userId)
    throw forbidden('The QuickBooks answer was for another workspace or person. Start connecting again.');
}

export type ConnectOutcome =
  | { readonly kind: 'connected'; readonly companyName: string; readonly resumed: boolean }
  | { readonly kind: 'different_company'; readonly companyName: string; readonly current: string | null };

/** Trades the code for tokens and stores the connection (the OAuth callback). */
export const finishConnect = scoped(async function finishConnect(
  ctx: DomainContext,
  input: {
    readonly code: string;
    readonly realmId: string;
    readonly state: string;
    readonly nonce: string | null;
  },
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<ConnectOutcome> {
  await requireRight(ctx, 'sync:manage');
  readState(input.state, input.nonce, ctx);
  if (!/^[0-9A-Za-z]{1,40}$/.test(input.realmId))
    throw invalid('QuickBooks did not say which company was picked. Start connecting again.');
  const tokens = await provider.exchangeCode(input.code, input.realmId);
  const companyName = cutText(await provider.companyName({ realmId: input.realmId, tokens }), 200);
  const existing = await loadConnection(db, ctx);
  const hasHistory = existing?.realmId
    ? ((
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and remote_id is not null`,
        )
      ).rows[0]?.n ?? 0) > 0
    : false;
  if (existing?.realmId && existing.realmId !== input.realmId && hasHistory) {
    const sealed = seal(JSON.stringify(tokens), tokenKey());
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update ledger.sync_connections set pending_realm_id = ${input.realmId}, pending_company_name = ${companyName}, pending_tokens_enc = ${sealed}, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
      );
      await logActivity(tx, ctx, {
        verb: 'sync.refused',
        entityType: 'sync',
        after: { reason: 'different_company', companyName, current: existing.companyName },
      });
    });
    return { kind: 'different_company', companyName, current: existing.companyName };
  }
  const resumed = Boolean(existing?.realmId && existing.realmId === input.realmId);
  await storeConnection(ctx, input.realmId, companyName, tokens, resumed);
  return { kind: 'connected', companyName, resumed };
});

async function storeConnection(
  ctx: DomainContext,
  realmId: string,
  companyName: string,
  tokens: Tokens,
  resumed: boolean,
): Promise<void> {
  const sealed = sealTokens(tokens);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`insert into ledger.sync_connections (org_id, provider, realm_id, company_name, status, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at, connected_by, tax_mode, last_error)
          values (${ctx.orgId}::uuid, ${PROVIDER}, ${realmId}, ${companyName}, 'connected', ${sealed.access}, ${sealed.refresh}, ${tokens.accessExpiresAt}::timestamptz, ${tokens.refreshExpiresAt}::timestamptz, ${ctx.userId}::uuid, 'item_liability', null)
          on conflict (org_id, provider) do update set realm_id = excluded.realm_id, company_name = excluded.company_name, status = 'connected',
             access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc, access_expires_at = excluded.access_expires_at,
             refresh_expires_at = excluded.refresh_expires_at, connected_by = excluded.connected_by, last_error = null,
             pending_realm_id = null, pending_company_name = null, pending_tokens_enc = null, updated_at = now()`,
    );
    await logActivity(tx, ctx, {
      verb: resumed ? 'sync.reconnected' : 'sync.connected',
      entityType: 'sync',
      after: { companyName, realmId },
    });
  });
  // Reconnecting the same company: anything posted while it was away is queued; unchanged records are not sent again.
  if (resumed) await queueRange(ctx, null);
}

/** The owner types the new company's name to start over with it: remote ids for QuickBooks are cleared. */
export const startFresh = scoped(async function startFresh(
  ctx: DomainContext,
  typedName: string,
): Promise<void> {
  const access = await requireRight(ctx, 'sync:manage');
  if (access.role !== 'owner')
    throw forbidden('Only the owner can start fresh with another QuickBooks company.');
  const found = await db.execute<{
    pending_realm_id: string | null;
    pending_company_name: string | null;
    pending_tokens_enc: string | null;
  }>(
    sql`select pending_realm_id, pending_company_name, pending_tokens_enc from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
  );
  const pending = found.rows[0];
  if (!pending?.pending_realm_id || !pending.pending_tokens_enc || !pending.pending_company_name)
    throw conflict('No other company is waiting. Connect QuickBooks and pick the company first.');
  if (typedName.trim().toLowerCase() !== pending.pending_company_name.trim().toLowerCase())
    throw invalid(`Type the company name exactly: ${pending.pending_company_name}.`, {
      companyName: 'Does not match.',
    });
  const tokens = JSON.parse(open(pending.pending_tokens_enc, tokenKey())) as Tokens;
  await db.transaction(async (tx) => {
    const refs = await tx.execute<{ local_type: string; local_id: string }>(
      sql`select local_type, local_id from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type in ('customer', 'vendor', 'account', 'item', 'term')`,
    );
    for (const row of refs.rows)
      await writeExternalRef(tx, ctx, row.local_type as 'customer', row.local_id, null);
    await tx.execute(
      sql`delete from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await tx.execute(
      sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await tx.execute(
      sql`update ledger.remote_changes set status = 'resolved', decided_at = now(), decided_by = ${ctx.userId}::uuid, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status = 'open'`,
    );
    await tx.execute(
      sql`update ledger.sync_connections set mapped_at = null, mappings = '{}'::jsonb, cdc_checked_at = null where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.fresh_start',
      entityType: 'sync',
      after: { companyName: pending.pending_company_name },
    });
  });
  await storeConnection(ctx, pending.pending_realm_id, pending.pending_company_name, tokens, false);
});

/** Leaves the other company aside and keeps the current connection as it was. */
export const dropPendingCompany = scoped(async function dropPendingCompany(
  ctx: DomainContext,
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  await db.transaction(async (tx) => {
    const pending = await tx.execute<{ name: string | null }>(
      sql`select pending_company_name as name from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and pending_realm_id is not null for update`,
    );
    if (!pending.rows[0]) return;
    await tx.execute(
      sql`update ledger.sync_connections set pending_realm_id = null, pending_company_name = null, pending_tokens_enc = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.pending_dropped',
      entityType: 'sync',
      before: { companyName: pending.rows[0].name },
    });
  });
});

/** Disconnect keeps the mappings and remote ids; reconnecting the same company resumes. */
export const disconnect = scoped(async function disconnect(
  ctx: DomainContext,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  const existing = await loadConnection(db, ctx);
  if (!existing || existing.status === 'disconnected') throw conflict('QuickBooks is not connected.');
  try {
    const conn = await openConnection(ctx, provider);
    await provider.revoke(conn);
  } catch (error) {
    if (!isSyncError(error)) console.error('[ledger] revoke on disconnect failed', error);
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`update ledger.sync_connections set status = 'disconnected', access_token_enc = null, refresh_token_enc = null, access_expires_at = null, refresh_expires_at = null, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.disconnected',
      entityType: 'sync',
      after: { companyName: existing.companyName },
    });
  });
});

/** Pause or resume sending. Records still queue while paused. */
export const setPaused = scoped(async function setPaused(ctx: DomainContext, paused: boolean): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  const existing = await loadConnection(db, ctx);
  if (!existing || existing.status === 'disconnected' || existing.status === 'needs_reconnect')
    throw conflict('Connect QuickBooks first.');
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`update ledger.sync_connections set status = ${paused ? 'paused' : 'connected'}, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    await logActivity(tx, ctx, { verb: paused ? 'sync.paused' : 'sync.resumed', entityType: 'sync' });
  });
});

/** Start date and sales tax approach (8.2, 8.4). */
export const saveSyncSettings = scoped(async function saveSyncSettings(
  ctx: DomainContext,
  input: { readonly startDate: string; readonly taxMode: TaxMode },
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  if (!ISO_DATE.test(input.startDate)) throw invalid('Pick a start date.', { startDate: 'Pick a date.' });
  if (!TAX_MODES.includes(input.taxMode))
    throw invalid('Pick how sales tax goes to QuickBooks.', { taxMode: 'Pick one.' });
  const existing = await loadConnection(db, ctx);
  if (!existing) throw conflict('Connect QuickBooks first.');
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`update ledger.sync_connections set start_date = ${input.startDate}::date, tax_mode = ${input.taxMode}, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    // Nothing dated before the start date waits to go.
    await tx.execute(
      sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and doc_date < ${input.startDate}::date`,
    );
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'sync',
      before: { startDate: existing.startDate, taxMode: existing.taxMode },
      after: input,
    });
  });
});

/** The first open month, the default start date (nothing before it is sent). */
export const defaultStartDate = scoped(async function defaultStartDate(ctx: DomainContext): Promise<string> {
  const found = await db.execute<{ month: string | null }>(
    sql`select (coalesce(max(period_month) filter (where status = 'closed') + interval '1 month', date_trunc('month', now())))::date::text as month from ledger.periods where org_id = ${ctx.orgId}::uuid`,
  );
  return found.rows[0]?.month ?? `${new Date().toISOString().slice(0, 7)}-01`;
});

export function assertTaxMode(value: string): TaxMode {
  if (!TAX_MODES.includes(value as TaxMode))
    throw new DomainError('VALIDATION', 'Pick how sales tax goes to QuickBooks.');
  return value as TaxMode;
}
