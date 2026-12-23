/**
 * Shared plumbing of the accounting sync (docs/ledger/SPEC.md 8): the connection row and its
 * sealed tokens (refreshed before they expire; a failed refresh sets `needs_reconnect` and pauses the
 * queue), `sync_objects` reads and writes, and the external ref columns the rest of KitStak reads
 * (`customer_profiles.external_refs.qbo_customer_id`, `core.vendors.external_refs.qbo_vendor_id`,
 * `accounts.external_refs.qbo_account_id`), always merged so another app's keys stay.
 */
import { setVendorAccountingRef } from '@kitstak/db/master-data';
import 'server-only';
import { notifyPeople } from './notifications';
import { sql } from 'drizzle-orm';
import { db, type Executor } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { open, seal } from '@/server/sync/crypto';
import { isSyncError, SyncError } from '@/server/sync/errors';
import type { AccountingProvider } from '@/server/sync/provider';
import { getProvider, tokenKey } from '@/server/sync/registry';
import type { Connection, RemoteRef, TaxMode, Tokens } from '@/server/sync/types';
import type { DomainContext } from './_shared';

export const PROVIDER = 'qbo' as const;
/** Refresh the access token when it has less than this left. */
const REFRESH_MARGIN_MS = 5 * 60_000;

export type ConnectionStatus = 'connected' | 'needs_reconnect' | 'paused' | 'disconnected';

export interface ConnectionRow {
  readonly status: ConnectionStatus;
  readonly realmId: string | null;
  readonly companyName: string | null;
  readonly startDate: string | null;
  readonly taxMode: TaxMode;
  readonly mappings: Record<string, unknown>;
  readonly mappedAt: string | null;
  readonly lastOkAt: string | null;
  readonly lastError: string | null;
  readonly cdcCheckedAt: string | null;
  readonly connectedBy: string | null;
  readonly pendingCompanyName: string | null;
  readonly accessTokenEnc: string | null;
  readonly refreshTokenEnc: string | null;
  readonly accessExpiresAt: string | null;
  readonly refreshExpiresAt: string | null;
}

type Ctx = Pick<DomainContext, 'orgId'>;

export const loadConnection = scoped(async function loadConnection(
  ex: Executor,
  ctx: Ctx,
): Promise<ConnectionRow | null> {
  const found = await ex.execute<{
    status: ConnectionStatus;
    realm_id: string | null;
    company_name: string | null;
    start_date: string | null;
    tax_mode: string | null;
    mappings: Record<string, unknown>;
    mapped_at: string | null;
    last_ok_at: string | null;
    last_error: string | null;
    cdc_checked_at: string | null;
    connected_by: string | null;
    pending_company_name: string | null;
    access_token_enc: string | null;
    refresh_token_enc: string | null;
    access_expires_at: string | null;
    refresh_expires_at: string | null;
  }>(
    sql`select status, realm_id, company_name, start_date::text, tax_mode, mappings, mapped_at::text, last_ok_at::text, last_error, cdc_checked_at::text, connected_by,
               pending_company_name, access_token_enc, refresh_token_enc, access_expires_at::text, refresh_expires_at::text
          from ledger.sync_connections where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
  );
  const row = found.rows[0];
  if (!row) return null;
  return {
    status: row.status,
    realmId: row.realm_id,
    companyName: row.company_name,
    startDate: row.start_date,
    taxMode: row.tax_mode === 'clearing_journal' ? 'clearing_journal' : 'item_liability',
    mappings: row.mappings ?? {},
    mappedAt: row.mapped_at,
    lastOkAt: row.last_ok_at,
    lastError: row.last_error,
    cdcCheckedAt: row.cdc_checked_at,
    connectedBy: row.connected_by,
    pendingCompanyName: row.pending_company_name,
    accessTokenEnc: row.access_token_enc,
    refreshTokenEnc: row.refresh_token_enc,
    accessExpiresAt: row.access_expires_at,
    refreshExpiresAt: row.refresh_expires_at,
  };
}, 1);

export function sealTokens(tokens: Tokens): { access: string; refresh: string } {
  const key = tokenKey();
  return { access: seal(tokens.accessToken, key), refresh: seal(tokens.refreshToken, key) };
}

/** Marks the connection as needing a new sign in: the queue pauses until someone reconnects. */
export const markNeedsReconnect = scoped(async function markNeedsReconnect(
  ctx: Ctx,
  message: string,
): Promise<void> {
  await db.execute(
    sql`update ledger.sync_connections set status = 'needs_reconnect', last_error = ${message.slice(0, 500)}, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and status in ('connected', 'paused')`,
  );
});

/**
 * The live connection with plain tokens, refreshed first when the access token is about to end.
 * Throws a `SyncError('auth')` (and sets `needs_reconnect`) when QuickBooks refuses the refresh.
 */
export const openConnection = scoped(async function openConnection(
  ctx: Ctx,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<Connection> {
  const row = await loadConnection(db, ctx);
  if (!row || !row.realmId || !row.accessTokenEnc || !row.refreshTokenEnc)
    throw new SyncError('setup', 'QuickBooks is not connected.');
  const key = tokenKey();
  let tokens: Tokens = {
    accessToken: open(row.accessTokenEnc, key),
    refreshToken: open(row.refreshTokenEnc, key),
    accessExpiresAt: row.accessExpiresAt ?? new Date(0).toISOString(),
    refreshExpiresAt: row.refreshExpiresAt ?? new Date(0).toISOString(),
  };
  if (Date.parse(tokens.accessExpiresAt) - Date.now() < REFRESH_MARGIN_MS)
    tokens = await refreshTokens(ctx, provider, { realmId: row.realmId, tokens });
  return { realmId: row.realmId, tokens };
});

/** Refreshes and stores new tokens. A refusal sets `needs_reconnect`. */
export const refreshTokens = scoped(async function refreshTokens(
  ctx: Ctx,
  provider: AccountingProvider,
  conn: Connection,
): Promise<Tokens> {
  try {
    const tokens = await provider.refresh(conn);
    const sealed = sealTokens(tokens);
    await db.execute(
      sql`update ledger.sync_connections set access_token_enc = ${sealed.access}, refresh_token_enc = ${sealed.refresh},
                 access_expires_at = ${tokens.accessExpiresAt}::timestamptz, refresh_expires_at = ${tokens.refreshExpiresAt}::timestamptz, updated_at = now()
           where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
    return tokens;
  } catch (error) {
    if (isSyncError(error) && error.kind === 'auth')
      await markNeedsReconnect(
        ctx,
        'QuickBooks no longer accepts the sign in. Someone who can manage the accounting tool connects it again.',
      );
    throw error;
  }
});

export interface SyncObjectRow {
  readonly id: string;
  readonly localType: string;
  readonly localId: string;
  readonly remoteType: string | null;
  readonly remoteId: string | null;
  readonly syncToken: string | null;
  readonly localVersion: number;
  readonly pushedHash: string | null;
  readonly remoteHash: string | null;
  readonly remoteExtra: RemoteRef['extra'];
  readonly status: 'synced' | 'pending' | 'failed' | 'conflict' | 'skipped';
  readonly stopped: boolean;
}

type ObjectSqlRow = {
  id: string;
  local_type: string;
  local_id: string;
  remote_type: string | null;
  remote_id: string | null;
  remote_sync_token: string | null;
  local_version: number | null;
  pushed_hash: string | null;
  remote_hash: string | null;
  remote_extra: RemoteRef['extra'] | null;
  status: SyncObjectRow['status'];
  stopped: boolean;
};

const toObject = (row: ObjectSqlRow): SyncObjectRow => ({
  id: row.id,
  localType: row.local_type,
  localId: row.local_id,
  remoteType: row.remote_type,
  remoteId: row.remote_id,
  syncToken: row.remote_sync_token,
  localVersion: row.local_version ?? 0,
  pushedHash: row.pushed_hash,
  remoteHash: row.remote_hash,
  remoteExtra: row.remote_extra ?? {},
  status: row.status,
  stopped: row.stopped,
});

const OBJECT_COLUMNS = sql`id, local_type, local_id, remote_type, remote_id, remote_sync_token, local_version, pushed_hash, remote_hash, remote_extra, status, stopped_at is not null as stopped`;

/**
 * What `pushed_hash` says from just before a send until its answer is saved: this mark and the hash of
 * what was sent, or `ASKED_SEVERAL` once more than one version of the record went out under one request
 * id. A row still marked later had its answer lost, so QuickBooks may hold the change (F-176).
 */
export const ASKED = 'asked:';
export const ASKED_SEVERAL = `${ASKED}several`;

export const findObject = scoped(async function findObject(
  ex: Executor,
  ctx: Ctx,
  localType: string,
  localId: string,
): Promise<SyncObjectRow | null> {
  const found = await ex.execute<ObjectSqlRow>(
    sql`select ${OBJECT_COLUMNS} from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
  );
  return found.rows[0] ? toObject(found.rows[0]) : null;
}, 1);

export const findByRemote = scoped(async function findByRemote(
  ex: Executor,
  ctx: Ctx,
  remoteType: string,
  remoteId: string,
): Promise<SyncObjectRow | null> {
  const found = await ex.execute<ObjectSqlRow>(
    sql`select ${OBJECT_COLUMNS} from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and remote_type = ${remoteType} and remote_id = ${remoteId} order by updated_at desc limit 1`,
  );
  return found.rows[0] ? toObject(found.rows[0]) : null;
}, 1);

/** Remote ids of every object of some local types, local id to remote id. */
export const remoteIdsOf = scoped(async function remoteIdsOf(
  ex: Executor,
  ctx: Ctx,
  localTypes: readonly string[],
): Promise<Map<string, { remoteId: string; remoteType: string | null; localType: string }>> {
  if (localTypes.length === 0) return new Map();
  const found = await ex.execute<{
    local_id: string;
    local_type: string;
    remote_id: string;
    remote_type: string | null;
  }>(
    sql`select local_id, local_type, remote_id, remote_type from ledger.sync_objects
         where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and remote_id is not null and local_type in (${sql.join(
           localTypes.map((type) => sql`${type}`),
           sql`, `,
         )})`,
  );
  return new Map(
    found.rows.map((row) => [
      `${row.local_type}:${row.local_id}`,
      { remoteId: row.remote_id, remoteType: row.remote_type, localType: row.local_type },
    ]),
  );
}, 1);

export interface ObjectWrite {
  readonly localType: string;
  readonly localId: string;
  readonly remoteType?: string | null;
  readonly remoteId?: string | null;
  readonly syncToken?: string | null;
  readonly localVersion?: number | null;
  readonly pushedHash?: string | null;
  readonly remoteHash?: string | null;
  readonly remoteExtra?: RemoteRef['extra'] | null;
  readonly status: SyncObjectRow['status'];
  readonly label?: string | null;
  readonly docDate?: string | null;
  readonly lastError?: string | null;
  readonly pushed?: boolean;
}

/** Inserts or updates one `sync_objects` row. Fields left undefined keep what is there. */
export const saveObject = scoped(async function saveObject(
  ex: Executor,
  ctx: Ctx,
  write: ObjectWrite,
): Promise<void> {
  const keep = (value: unknown) => value === undefined;
  await ex.execute(
    sql`insert into ledger.sync_objects (org_id, provider, local_type, local_id, remote_type, remote_id, remote_sync_token, local_version, pushed_hash, remote_hash, remote_extra, status, label, doc_date, last_error, last_pushed_at)
        values (${ctx.orgId}::uuid, ${PROVIDER}, ${write.localType}, ${write.localId}::uuid, ${write.remoteType ?? null}, ${write.remoteId ?? null}, ${write.syncToken ?? null},
                ${write.localVersion ?? null}, ${write.pushedHash ?? null}, ${write.remoteHash ?? null}, ${JSON.stringify(write.remoteExtra ?? {})}::jsonb, ${write.status},
                ${write.label ?? null}, ${write.docDate ?? null}::date, ${write.lastError ?? null}, ${write.pushed ? sql`now()` : sql`null`})
        on conflict (org_id, provider, local_type, local_id) do update set
          remote_type = ${keep(write.remoteType) ? sql`ledger.sync_objects.remote_type` : sql`excluded.remote_type`},
          remote_id = ${keep(write.remoteId) ? sql`ledger.sync_objects.remote_id` : sql`excluded.remote_id`},
          remote_sync_token = ${keep(write.syncToken) ? sql`ledger.sync_objects.remote_sync_token` : sql`excluded.remote_sync_token`},
          local_version = ${keep(write.localVersion) ? sql`ledger.sync_objects.local_version` : sql`excluded.local_version`},
          pushed_hash = ${keep(write.pushedHash) ? sql`ledger.sync_objects.pushed_hash` : sql`excluded.pushed_hash`},
          remote_hash = ${keep(write.remoteHash) ? sql`ledger.sync_objects.remote_hash` : sql`excluded.remote_hash`},
          remote_extra = ${keep(write.remoteExtra) ? sql`ledger.sync_objects.remote_extra` : sql`excluded.remote_extra`},
          label = coalesce(excluded.label, ledger.sync_objects.label),
          doc_date = coalesce(excluded.doc_date, ledger.sync_objects.doc_date),
          status = excluded.status,
          last_error = excluded.last_error,
          last_pushed_at = ${write.pushed ? sql`now()` : sql`ledger.sync_objects.last_pushed_at`},
          updated_at = now()`,
  );
}, 1);

/** Writes the remote id where the rest of KitStak reads it (merged; never drops another key). */
export const writeExternalRef = scoped(async function writeExternalRef(
  ex: Executor,
  ctx: Ctx,
  kind: 'customer' | 'vendor' | 'account' | 'item' | 'term',
  localId: string,
  remoteId: string | null,
): Promise<void> {
  const keyName = {
    customer: 'qbo_customer_id',
    vendor: 'qbo_vendor_id',
    account: 'qbo_account_id',
    item: 'qbo_item_id',
    term: 'qbo_term_id',
  }[kind];
  const value =
    remoteId === null
      ? sql`external_refs - ${keyName}`
      : sql`external_refs || jsonb_build_object(${keyName}::text, ${remoteId}::text)`;
  if (kind === 'customer')
    await ex.execute(
      sql`update ledger.customer_profiles set external_refs = ${value}, updated_at = now() where org_id = ${ctx.orgId}::uuid and customer_id = ${localId}::uuid`,
    );
  else if (kind === 'vendor') await setVendorAccountingRef(ex, ctx.orgId, localId, remoteId);
  else if (kind === 'account')
    await ex.execute(
      sql`update ledger.accounts set external_refs = ${value}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${localId}::uuid`,
    );
  else if (kind === 'item')
    await ex.execute(
      sql`update ledger.items set external_refs = ${value}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${localId}::uuid`,
    );
  else
    await ex.execute(
      sql`update ledger.terms set external_refs = ${value}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${localId}::uuid`,
    );
}, 1);

/** The people who should hear about sync problems (owners and admins). */
export const syncManagers = scoped(async function syncManagers(ex: Executor, ctx: Ctx): Promise<string[]> {
  const found = await ex.execute<{ user_id: string }>(
    sql`select m.user_id from core.member m
          left join ledger.member_roles r on r.org_id = m.organization_id and r.user_id = m.user_id
         where m.organization_id = ${ctx.orgId}::uuid and (r.role in ('owner', 'admin') or (r.role is null and m.role in ('owner', 'admin')))`,
  );
  return found.rows.map((row) => row.user_id);
}, 1);

/** One notification to each person who manages the sync. */
export const notifySyncManagers = scoped(async function notifySyncManagers(
  ex: Executor,
  ctx: Ctx,
  kind: string,
  params: Record<string, unknown>,
  url = '/settings/accounting',
): Promise<void> {
  const people = await syncManagers(ex, ctx);
  await notifyPeople(ex, ctx.orgId, people, kind, params, url);
}, 1);
