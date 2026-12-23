/**
 * What happens in QuickBooks (docs/ledger/SPEC.md 8.5 "Conflicts", "Made in QuickBooks").
 *
 * Two feeds tell Ledger about changes there: the webhook (`/api/v1/webhooks/qbo`, signature checked
 * in the route, notifications saved to `sync_remote_events` and read a minute later, after Ledger's own
 * push committed) and the change data capture poll every 30 minutes. Both land in `classifyChange`:
 *   - a record Ledger made, changed there in the fields Ledger owns: a conflict. It is not
 *     overwritten; Settings, Accounting tool shows both versions with "Send Ledger's version" or
 *     "Keep QuickBooks and stop syncing this one" (logged, listed in the close);
 *   - changed there only in fields Ledger does not own (an email sent): the new SyncToken is kept;
 *   - deleted there: a conflict too;
 *   - an invoice, bill, payment or expense made there on or after the start date: "Made in
 *     QuickBooks, not in Ledger" with "Bring into Ledger" or "Ignore".
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import { sql } from 'drizzle-orm';
import { scheduledScopes } from '@kitstak/db/tenant-settings';
import { db, type Executor, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { buildSyncDoc } from '@/server/sync/docs';
import { amountToCents } from '@/server/sync/providers/qbo-map';
import { isSyncError } from '@/server/sync/errors';
import type { AccountingProvider } from '@/server/sync/provider';
import { getProvider } from '@/server/sync/registry';
import { changeWindow, hashOf, parseInstant } from '@/server/sync/rules';
import { isDocType, type Connection, type RemoteChange } from '@/server/sync/types';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import { mayLedger, assertRight, requireRight } from './access';
import { logActivity } from './activity';
import { insertCustomer } from './customers';
import { createInvoiceDraftInTx } from './invoices';
import { sendInTx } from './invoice-posting';
import { createBillInTx, friendly as billError } from './bills';
import { approveInTx } from './bill-approval';
import { recordPaymentInTx } from './payments';
import { createExpenseInTx } from './expenses';
import { approveExpenseInTx } from './expense-approval';
import { insertVendor } from './vendors';
import { asDomainError } from './posting';
import {
  ASKED,
  findByRemote,
  loadConnection,
  notifySyncManagers,
  openConnection,
  PROVIDER,
  saveObject,
} from './sync-core';
import { enqueueSync } from './sync-outbox';
import type { DomainContext } from './_shared';

/** Webhook notifications wait this long, so Ledger's own push has committed its remote id. */
const SETTLE_SECONDS = 60;
/** The change data capture poll runs at most this often. */
export const CDC_EVERY_MINUTES = 30;

interface WebhookEntity {
  readonly realmId: string;
  readonly name: string;
  readonly id: string;
  readonly operation: string;
  readonly lastUpdated: string | null;
}

const OPERATIONS = new Set(['Create', 'Update', 'Delete', 'Void', 'Merge', 'Emailed']);

/** Both Intuit webhook shapes: `eventNotifications` and the CloudEvents list. */
export function parseWebhook(body: unknown): WebhookEntity[] {
  const out: WebhookEntity[] = [];
  const legacy = (body as { eventNotifications?: unknown[] } | null)?.eventNotifications;
  if (Array.isArray(legacy)) {
    for (const note of legacy as { realmId?: unknown; dataChangeEvent?: { entities?: unknown[] } }[]) {
      for (const entity of (note.dataChangeEvent?.entities ?? []) as Record<string, unknown>[]) {
        const operation = String(entity.operation ?? '');
        if (typeof note.realmId !== 'string' || !OPERATIONS.has(operation)) continue;
        out.push({
          realmId: note.realmId,
          name: String(entity.name ?? ''),
          id: String(entity.id ?? ''),
          operation,
          lastUpdated: typeof entity.lastUpdated === 'string' ? entity.lastUpdated : null,
        });
      }
    }
  } else if (Array.isArray(body)) {
    for (const event of body as Record<string, unknown>[]) {
      const match = /^qbo\.([a-z]+)\.([a-z]+)\.v\d+$/i.exec(String(event.type ?? ''));
      if (!match || typeof event.intuitaccountid !== 'string') continue;
      const verb = match[2]!.toLowerCase();
      const operation = {
        created: 'Create',
        updated: 'Update',
        deleted: 'Delete',
        voided: 'Void',
        merged: 'Merge',
        emailed: 'Emailed',
      }[verb];
      if (!operation) continue;
      const names: Record<string, string> = {
        invoice: 'Invoice',
        bill: 'Bill',
        payment: 'Payment',
        purchase: 'Purchase',
        creditmemo: 'CreditMemo',
        vendorcredit: 'VendorCredit',
        billpayment: 'BillPayment',
        deposit: 'Deposit',
        transfer: 'Transfer',
        journalentry: 'JournalEntry',
      };
      out.push({
        realmId: event.intuitaccountid,
        name: names[match[1]!.toLowerCase()] ?? match[1]!,
        id: String(event.intuitentityid ?? ''),
        operation,
        lastUpdated: typeof event.time === 'string' ? event.time : null,
      });
    }
  }
  return out.filter((row) => row.name !== '' && row.id !== '');
}

/**
 * Saves webhook notifications for every workspace connected to that QuickBooks company. Runs with
 * no workspace (the webhook names a company, not a workspace), so it finds them as the system.
 */
export async function recordWebhook(body: unknown): Promise<number> {
  const entities = parseWebhook(body);
  if (entities.length === 0) return 0;
  return asSystem('QuickBooks webhook: find the workspaces connected to the company it names', async () => {
    const targets = await scheduledScopes(db);
    let saved = 0;
    for (const org of targets) {
      for (const entity of entities) {
        const result = await asSystem(
          'Match connected QuickBooks realm in workspace',
          () =>
            db.execute(
              sql`insert into ledger.sync_remote_events (org_id, provider, remote_type, remote_id, operation, changed_at)
            select c.org_id, c.provider, ${entity.name}, ${entity.id}, ${entity.operation}, ${entity.lastUpdated}::timestamptz
              from ledger.sync_connections c where c.provider = ${PROVIDER} and c.realm_id = ${entity.realmId} and c.status <> 'disconnected'
            on conflict do nothing`,
            ),
          org,
        );
        saved += result.rowCount ?? 0;
      }
    }
    return saved;
  });
}

export type ChangeOutcome = 'conflict' | 'token_kept' | 'made_in_remote' | 'ignored';

/** One change seen in QuickBooks, from the webhook or the change feed. */
export const classifyChange = scoped(async function classifyChange(
  ctx: DomainContext,
  provider: AccountingProvider,
  conn: Connection,
  change: RemoteChange,
  startDate: string | null,
): Promise<ChangeOutcome> {
  const known = await findByRemote(db, ctx, change.remoteType, change.remoteId);
  if (known && known.localType !== 'customer' && known.localType !== 'vendor' && isDocType(known.localType)) {
    if (known.stopped || known.pushedHash === 'void' || known.status === 'conflict') return 'ignored';
    if (known.status === 'skipped' && known.pushedHash === null) return 'ignored';
    if (change.operation === 'Delete' || change.operation === 'Void') {
      const doc = await buildSyncDoc(db, ctx, known.localType, known.localId);
      if (!doc || doc.voided) return 'ignored';
      await openConflict(
        ctx,
        known.localType,
        known.localId,
        doc.label,
        doc.date,
        change,
        null,
        'deleted_in_remote',
      );
      return 'conflict';
    }
    // Our own send, whose answer was lost. The retry settles it, and looks for a change made there too.
    if (known.pushedHash?.startsWith(ASKED)) return 'ignored';
    const entity = change.entity ?? (await provider.read(conn, change.remoteType, change.remoteId));
    if (!entity) return 'ignored';
    const token = entity.SyncToken === undefined ? null : String(entity.SyncToken);
    if (provider.ownedHashOf(change.remoteType, entity) === known.remoteHash) {
      await db.execute(
        sql`update ledger.sync_objects set remote_sync_token = ${token}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${known.id}::uuid`,
      );
      return 'token_kept';
    }
    const doc = await buildSyncDoc(db, ctx, known.localType, known.localId);
    await openConflict(
      ctx,
      known.localType,
      known.localId,
      doc?.label ?? known.localType,
      doc?.date ?? null,
      change,
      entity,
      'changed_in_remote',
    );
    return 'conflict';
  }
  if (known) return 'ignored';
  if (change.operation !== 'Create' && change.operation !== 'Update') return 'ignored';
  if (!provider.bringInTypes.includes(change.remoteType)) return 'ignored';
  const entity = change.entity ?? (await provider.read(conn, change.remoteType, change.remoteId));
  if (!entity) return 'ignored';
  // Ledger's own records carry this note; a push whose answer was lost is not "made in QuickBooks".
  if (typeof entity.PrivateNote === 'string' && entity.PrivateNote.includes('KitStak Ledger'))
    return 'ignored';
  const summary = provider.summarize(change.remoteType, entity);
  if (startDate && summary.date && summary.date < startDate) return 'ignored';
  const result = await db.execute(
    sql`insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, remote_sync_token, label, doc_date, amount_cents)
        select ${ctx.orgId}::uuid, ${PROVIDER}, ${change.remoteType}, ${change.remoteId}, 'made_in_remote', ${JSON.stringify(entity)}::jsonb,
               ${entity.SyncToken === undefined ? null : String(entity.SyncToken)}, ${`${summary.label}${summary.partyName ? `, ${summary.partyName}` : ''}`}, ${summary.date}::date, ${summary.amountCents?.toString() ?? null}::bigint
         where not exists (select 1 from ledger.remote_changes r where r.org_id = ${ctx.orgId}::uuid and r.provider = ${PROVIDER} and r.remote_type = ${change.remoteType} and r.remote_id = ${change.remoteId} and r.kind = 'made_in_remote')
        on conflict do nothing`,
  );
  if ((result.rowCount ?? 0) > 0)
    await db.transaction((tx) =>
      notifySyncManagers(tx, ctx, 'sync.made_in_remote', { label: summary.label }),
    );
  return 'made_in_remote';
});

async function openConflict(
  ctx: DomainContext,
  localType: string,
  localId: string,
  label: string,
  date: string | null,
  change: RemoteChange,
  entity: Record<string, unknown> | null,
  kind: 'changed_in_remote' | 'deleted_in_remote',
): Promise<void> {
  await db.transaction(async (tx) => {
    await saveObject(tx, ctx, {
      localType,
      localId,
      status: 'conflict',
      lastError:
        kind === 'changed_in_remote'
          ? 'Changed in QuickBooks after Ledger sent it.'
          : 'Deleted or voided in QuickBooks after Ledger sent it.',
    });
    await tx.execute(
      sql`insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, local_type, local_id, remote_sync_token, label, doc_date, amount_cents)
          values (${ctx.orgId}::uuid, ${PROVIDER}, ${change.remoteType}, ${change.remoteId}, ${kind}, ${JSON.stringify(entity ?? {})}::jsonb, ${localType}, ${localId}::uuid,
                  ${entity?.SyncToken === undefined ? null : String(entity.SyncToken)}, ${label}, ${date}::date, ${entity ? amountToCents(entity.TotalAmt ?? entity.Amount ?? 0).toString() : null}::bigint)
          on conflict (org_id, provider, remote_type, remote_id, kind) where status = 'open' do update set payload = excluded.payload, remote_sync_token = excluded.remote_sync_token, seen_at = now(), updated_at = now()`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.conflict',
      entityType: localType,
      entityId: localId,
      after: { label, kind },
    });
    await notifySyncManagers(tx, ctx, 'sync.conflict', { label });
  });
}

export interface RemoteFeedResult {
  readonly events: number;
  readonly polled: boolean;
  readonly conflicts: number;
  readonly madeInRemote: number;
  /** Set when Ledger had not read the feed for longer than it keeps: changes made there before this were not read. */
  readonly missedBefore: string | null;
}

/** What a gap in the change feed means, in plain words. */
export function feedGapWords(missedBefore: string, days: number): string {
  const day = new Date(missedBefore).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `QuickBooks only shares the last ${days} days of changes, and Ledger had not read them for longer than that. Changes made in QuickBooks before ${day} were not read. Use Send again for those months so both sides match.`;
}

/** Reads waiting webhook notifications and, every 30 minutes, the change feed (from where it last read, at most as far back as the feed keeps). */
export const readRemoteChanges = scoped(async function readRemoteChanges(
  ctx: DomainContext,
  options: {
    readonly provider?: AccountingProvider;
    readonly force?: boolean;
    readonly settleSeconds?: number;
  } = {},
): Promise<RemoteFeedResult> {
  const provider = options.provider ?? getProvider(PROVIDER);
  const connection = await loadConnection(db, ctx);
  if (!connection || connection.status !== 'connected' || !connection.mappedAt)
    return { events: 0, polled: false, conflicts: 0, madeInRemote: 0, missedBefore: null };
  let conn: Connection;
  try {
    conn = await openConnection(ctx, provider);
  } catch (error) {
    if (isSyncError(error))
      return { events: 0, polled: false, conflicts: 0, madeInRemote: 0, missedBefore: null };
    throw error;
  }
  let conflicts = 0;
  let made = 0;
  const count = (outcome: ChangeOutcome) => {
    if (outcome === 'conflict') conflicts += 1;
    if (outcome === 'made_in_remote') made += 1;
  };
  const waiting = await db.execute<{
    id: string;
    remote_type: string;
    remote_id: string;
    operation: RemoteChange['operation'];
    changed_at: string | null;
  }>(
    sql`select id, remote_type, remote_id, operation, changed_at::text from ledger.sync_remote_events
         where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and processed_at is null and attempts < 5 and received_at <= now() - make_interval(secs => ${options.settleSeconds ?? SETTLE_SECONDS})
         order by received_at limit 200`,
  );
  for (const row of waiting.rows) {
    try {
      count(
        await classifyChange(
          ctx,
          provider,
          conn,
          {
            remoteType: row.remote_type,
            remoteId: row.remote_id,
            operation: row.operation,
            changedAt: row.changed_at,
            entity: null,
          },
          connection.startDate,
        ),
      );
      await db.execute(
        sql`update ledger.sync_remote_events set processed_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid`,
      );
    } catch (error) {
      await db.execute(
        sql`update ledger.sync_remote_events set attempts = attempts + 1, last_error = ${isSyncError(error) ? error.message : 'Unexpected error'}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid`,
      );
    }
  }
  // The cursor comes back from Postgres as text ("2026-12-02 10:21:47.461-06"), so it is parsed, never passed on as it is.
  const checked = parseInstant(connection.cdcCheckedAt);
  const due = options.force || !checked || checked.getTime() < Date.now() - CDC_EVERY_MINUTES * 60_000;
  let missedBefore: string | null = null;
  if (due) {
    const started = new Date();
    const window = changeWindow(
      connection.cdcCheckedAt,
      connection.mappedAt,
      started,
      provider.changeFeedDays,
    );
    const changes = await provider.fetchChanges(conn, window.since, provider.watchedTypes);
    for (const change of changes)
      count(await classifyChange(ctx, provider, conn, change, connection.startDate));
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update ledger.sync_connections set cdc_checked_at = ${started.toISOString()}::timestamptz, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
      );
      if (window.missedBefore) {
        missedBefore = window.missedBefore;
        await logActivity(tx, ctx, {
          verb: 'sync.feed_gap',
          entityType: 'sync',
          after: { missedBefore, message: feedGapWords(missedBefore, provider.changeFeedDays) },
        });
      }
    });
  }
  return { events: waiting.rows.length, polled: due, conflicts, madeInRemote: made, missedBefore };
});

async function openChange(
  ctx: DomainContext,
  id: string,
): Promise<{
  id: string;
  kind: string;
  status: string;
  remote_type: string;
  remote_id: string;
  local_type: string | null;
  local_id: string | null;
  payload: Record<string, unknown>;
  remote_sync_token: string | null;
  label: string | null;
}> {
  const found = await db.execute<{
    id: string;
    kind: string;
    status: string;
    remote_type: string;
    remote_id: string;
    local_type: string | null;
    local_id: string | null;
    payload: Record<string, unknown>;
    remote_sync_token: string | null;
    label: string | null;
  }>(
    sql`select id, kind, status, remote_type, remote_id, local_type, local_id, payload, remote_sync_token, label from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  const row = found.rows[0];
  if (!row) throw notFound('That change');
  if (row.status !== 'open') throw conflict('Someone already decided this one.');
  return row;
}

/**
 * A conflict decided: "Send Ledger's version" (pushes over QuickBooks with the token it now has,
 * or makes it again when it was deleted there) or "Keep QuickBooks and stop syncing this one".
 */
export const resolveConflict = scoped(async function resolveConflict(
  ctx: DomainContext,
  id: string,
  choice: 'send_ledger' | 'keep_remote',
  note: string | null = null,
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  const change = await openChange(ctx, id);
  if (
    change.kind === 'made_in_remote' ||
    !change.local_type ||
    !change.local_id ||
    !isDocType(change.local_type)
  )
    throw invalid('That is not a conflict.');
  const localType = change.local_type;
  const localId = change.local_id;
  const doc = await buildSyncDoc(db, ctx, localType, localId);
  await db.transaction(async (tx) => {
    if (choice === 'send_ledger') {
      if (change.kind === 'deleted_in_remote') {
        await tx.execute(
          // The next version: the last send may have landed with its answer lost, and its request id would get that answer again.
          sql`update ledger.sync_objects set local_version = coalesce(local_version, 0) + 1, remote_id = null, remote_type = null, remote_sync_token = null, remote_extra = '{}'::jsonb, pushed_hash = null, remote_hash = null, status = 'pending', updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
        );
      } else {
        const remoteHash = getProvider(PROVIDER).ownedHashOf(change.remote_type, change.payload);
        await tx.execute(
          sql`update ledger.sync_objects set remote_sync_token = coalesce(${change.remote_sync_token}, remote_sync_token), remote_hash = ${remoteHash}, pushed_hash = null, status = 'pending', updated_at = now()
               where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
        );
      }
      if (doc)
        await enqueueSync(tx, ctx, localType, localId, doc.date, "Ledger's version sent over QuickBooks");
    } else {
      await tx.execute(
        sql`update ledger.sync_objects set status = 'skipped', stopped_at = now(), stopped_by = ${ctx.userId}::uuid, stop_note = ${note?.slice(0, 500) ?? 'Kept as it is in QuickBooks.'}, remote_sync_token = coalesce(${change.remote_sync_token}, remote_sync_token), updated_at = now()
             where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
      );
      await tx.execute(
        sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
      );
    }
    await tx.execute(
      sql`update ledger.remote_changes set status = 'resolved', decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.resolved',
      entityType: localType,
      entityId: localId,
      after: { choice, label: doc?.label ?? change.label, note },
    });
  });
});

/** "Made in QuickBooks": ignore it. */
export const ignoreRemote = scoped(async function ignoreRemote(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'sync:manage');
  const change = await openChange(ctx, id);
  if (change.kind !== 'made_in_remote') throw invalid('Only something made in QuickBooks can be ignored.');
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`update ledger.remote_changes set status = 'ignored', decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'sync.ignored',
      entityType: 'remote',
      after: { label: change.label, remoteType: change.remote_type, remoteId: change.remote_id },
    });
  });
});

/* ------------------------------------------------------------------ bring into Ledger */

const ref = (value: unknown): string | null => {
  const v = (value as { value?: unknown } | undefined)?.value;
  return v === undefined || v === null ? null : String(v);
};
const refName = (value: unknown): string | null =>
  ((value as { name?: unknown } | undefined)?.name as string | undefined) ?? null;
const lines = (entity: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(entity.Line) ? (entity.Line as Record<string, unknown>[]) : [];
const money = (cents: bigint): string => {
  const sign = cents < BigInt(0) ? '-' : '';
  const abs = cents < BigInt(0) ? -cents : cents;
  return `${sign}${abs / BigInt(100)}.${(abs % BigInt(100)).toString().padStart(2, '0')}`;
};

async function ledgerAccountFor(
  ex: Executor,
  ctx: DomainContext,
  remoteAccountId: string | null,
  fallbackKey: string | null,
): Promise<string> {
  if (remoteAccountId) {
    const found = await ex.execute<{ local_id: string }>(
      sql`select local_id from ledger.sync_objects where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = 'account' and remote_id = ${remoteAccountId} order by updated_at desc limit 1`,
    );
    if (found.rows[0]) return found.rows[0].local_id;
  }
  if (fallbackKey) {
    const found = await ex.execute<{ id: string }>(
      sql`select id from ledger.accounts where org_id = ${ctx.orgId}::uuid and system_key = ${fallbackKey}`,
    );
    if (found.rows[0]) return found.rows[0].id;
  }
  throw invalid(
    'A QuickBooks account on it is not matched to a Ledger account. Match it on Match accounts first.',
  );
}

/**
 * The Ledger customer or vendor of a QuickBooks one, made when it is new. It runs on the bring in
 * transaction, so a bring in that fails leaves no customer or vendor behind.
 */
async function partyFor(
  tx: Transaction,
  ctx: DomainContext,
  access: LedgerAccess,
  kind: 'customer' | 'vendor',
  remoteId: string | null,
  name: string | null,
): Promise<string> {
  if (!remoteId) throw invalid(`It has no ${kind} in QuickBooks.`);
  const known = await findByRemote(tx, ctx, kind === 'customer' ? 'Customer' : 'Vendor', remoteId);
  if (known) return known.localId;
  const label = cutText(name ?? `QuickBooks ${kind} ${remoteId}`, 120);
  assertRight(ctx, access, kind === 'customer' ? 'invoice:write' : 'bill:enter');
  const local =
    kind === 'customer'
      ? await insertCustomer(tx, ctx, {
          code: `QB${remoteId}`.slice(0, 20),
          name: label,
          phone: null,
          billingContactName: null,
          billingEmails: [],
          billingAddress: null,
          termsId: null,
          defaultTaxRateId: null,
          taxExempt: false,
          exemptionNote: null,
          remindersEnabled: true,
          notes: 'Brought in from QuickBooks.',
        })
      : await insertVendor(tx, ctx, {
          name: label,
          kinds: ['supplier'],
          email: null,
          phone: null,
          address: null,
          notes: 'Brought in from QuickBooks.',
          termsId: null,
          defaultAccountId: null,
          tracks1099: false,
          w9OnFile: false,
        });
  await saveObject(tx, ctx, {
    localType: kind,
    localId: local,
    remoteType: kind === 'customer' ? 'Customer' : 'Vendor',
    remoteId,
    status: 'synced',
    label,
  });
  return local;
}

async function itemAccount(
  provider: AccountingProvider,
  conn: Connection,
  itemId: string | null,
): Promise<string | null> {
  if (!itemId) return null;
  const item = await provider.read(conn, 'Item', itemId);
  return ref(item?.IncomeAccountRef) ?? ref(item?.ExpenseAccountRef);
}

/**
 * Makes the Ledger record, posts it and links the remote id. Nothing is sent back.
 *
 * QuickBooks is read first. Then ONE transaction holds the change row (`for update`, so a second
 * click waits and then reads "already decided"), makes and posts the record, links it, takes its
 * outbox row back out and marks the change brought in. A failure anywhere leaves nothing: no
 * posted record without its link, and nothing queued to go to QuickBooks as new.
 */
export const bringIntoLedger = scoped(async function bringIntoLedger(
  ctx: DomainContext,
  id: string,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<{ readonly localType: string; readonly localId: string }> {
  const access = await requireRight(ctx, 'sync:manage');
  const change = await openChange(ctx, id);
  if (change.kind !== 'made_in_remote') throw invalid('Only something made in QuickBooks can be brought in.');
  const conn = await openConnection(ctx, provider);
  const entity = (await provider.read(conn, change.remote_type, change.remote_id)) ?? change.payload;
  const date = String(entity.TxnDate ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw invalid('It has no date in QuickBooks.');
  // Every QuickBooks read happens before the transaction opens: the account of each item on an invoice.
  const itemAccounts = new Map<string, string | null>();
  if (change.remote_type === 'Invoice') {
    for (const line of lines(entity).filter((row) => row.DetailType === 'SalesItemLineDetail')) {
      const itemId = ref(((line.SalesItemLineDetail ?? {}) as Record<string, unknown>).ItemRef);
      if (itemId && !itemAccounts.has(itemId))
        itemAccounts.set(itemId, await itemAccount(provider, conn, itemId));
    }
  }
  return db.transaction((tx) => bringInTx(tx, ctx, change, entity, date, itemAccounts, provider, access));
});

/** The bring in on one transaction, with what QuickBooks said already read. */
async function bringInTx(
  tx: Transaction,
  ctx: DomainContext,
  change: Awaited<ReturnType<typeof openChange>>,
  entity: Record<string, unknown>,
  date: string,
  itemAccounts: ReadonlyMap<string, string | null>,
  provider: AccountingProvider,
  access: LedgerAccess,
): Promise<{ readonly localType: string; readonly localId: string }> {
  const id = change.id;
  // The change is held until this commits: a second bring in waits here, then finds it decided.
  const held = await tx.execute<{ kind: string; status: string }>(
    sql`select kind, status from ledger.remote_changes where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid for update`,
  );
  if (!held.rows[0]) throw notFound('That change');
  if (held.rows[0].status !== 'open') throw conflict('Someone already decided this one.');
  if (held.rows[0].kind !== 'made_in_remote')
    throw invalid('Only something made in QuickBooks can be brought in.');
  let localType: 'invoice' | 'bill' | 'payment' | 'expense';
  let localId: string;
  try {
    if (change.remote_type === 'Invoice') {
      if (
        amountToCents((entity.TxnTaxDetail as { TotalTax?: unknown } | undefined)?.TotalTax ?? 0) !==
        BigInt(0)
      )
        throw invalid(
          'This invoice has QuickBooks sales tax on it. Make it in Ledger by hand with the tax rate, then keep the QuickBooks one or void it there.',
        );
      const customerId = await partyFor(
        tx,
        ctx,
        access,
        'customer',
        ref(entity.CustomerRef),
        refName(entity.CustomerRef),
      );
      const invoiceLines = [];
      for (const line of lines(entity).filter((row) => row.DetailType === 'SalesItemLineDetail')) {
        const detail = (line.SalesItemLineDetail ?? {}) as Record<string, unknown>;
        const accountId = await ledgerAccountFor(
          tx,
          ctx,
          itemAccounts.get(ref(detail.ItemRef) ?? '') ?? null,
          'default_revenue',
        );
        invoiceLines.push({
          itemId: null,
          description: cutText(String(line.Description ?? refName(detail.ItemRef) ?? 'From QuickBooks'), 500),
          quantity: '1',
          unitPrice: money(amountToCents(line.Amount)),
          accountId,
          taxRateId: null,
          serviceDate: null,
        });
      }
      if (invoiceLines.length === 0) throw invalid('This invoice has no lines Ledger can read.');
      assertRight(ctx, access, 'invoice:write');
      localId = await createInvoiceDraftInTx(tx, ctx, 'invoice', {
        customerId,
        issueDate: date,
        termsId: null,
        dueDate: typeof entity.DueDate === 'string' ? entity.DueDate : null,
        poNumber: null,
        memo: `QuickBooks invoice ${String(entity.DocNumber ?? change.remote_id)}`,
        internalNote: 'Brought in from QuickBooks.',
        lines: invoiceLines,
      });
      await sendInTx(tx, ctx, localId, { email: false });
      localType = 'invoice';
    } else if (change.remote_type === 'Bill') {
      const vendorId = await partyFor(
        tx,
        ctx,
        access,
        'vendor',
        ref(entity.VendorRef),
        refName(entity.VendorRef),
      );
      const billLines = [];
      for (const line of lines(entity)) {
        if (line.DetailType !== 'AccountBasedExpenseLineDetail')
          throw invalid('This bill has item lines. Make it in Ledger by hand.');
        const detail = (line.AccountBasedExpenseLineDetail ?? {}) as Record<string, unknown>;
        billLines.push({
          description: cutText(String(line.Description ?? 'From QuickBooks'), 500),
          accountId: await ledgerAccountFor(tx, ctx, ref(detail.AccountRef), null),
          quantity: null,
          unitPrice: null,
          amountCents: amountToCents(line.Amount),
        });
      }
      assertRight(ctx, access, 'bill:enter');
      const saved = await createBillInTx(tx, ctx, {
        kind: 'bill',
        vendorId,
        vendorRef: typeof entity.DocNumber === 'string' ? entity.DocNumber : null,
        billDate: date,
        dueDate: typeof entity.DueDate === 'string' ? entity.DueDate : null,
        termsId: null,
        memo: 'Brought in from QuickBooks.',
        lines: billLines,
      }).catch((error: unknown) => {
        throw billError(error);
      });
      await approveInTx(tx, ctx, saved.id, { auto: true });
      localId = saved.id;
      localType = 'bill';
    } else if (change.remote_type === 'Payment') {
      const customerId = await partyFor(
        tx,
        ctx,
        access,
        'customer',
        ref(entity.CustomerRef),
        refName(entity.CustomerRef),
      );
      const applications = [];
      for (const line of lines(entity)) {
        for (const txn of (Array.isArray(line.LinkedTxn) ? line.LinkedTxn : []) as {
          TxnId?: string;
          TxnType?: string;
        }[]) {
          if (txn.TxnType !== 'Invoice' || !txn.TxnId) continue;
          const invoice = await findByRemote(tx, ctx, 'Invoice', String(txn.TxnId));
          if (!invoice)
            throw invalid(
              'This payment pays a QuickBooks invoice that is not in Ledger. Bring that invoice in first.',
            );
          applications.push({ invoiceId: invoice.localId, amountCents: amountToCents(line.Amount) });
        }
      }
      const depositRemote = ref(entity.DepositToAccountRef);
      const deposit = depositRemote
        ? await ledgerAccountFor(tx, ctx, depositRemote, null).catch(() => null)
        : null;
      const depositKind = deposit
        ? (
            await tx.execute<{ subtype: string }>(
              sql`select subtype from ledger.accounts where org_id = ${ctx.orgId}::uuid and id = ${deposit}::uuid`,
            )
          ).rows[0]?.subtype
        : null;
      assertRight(ctx, access, 'payment:record');
      const made = await recordPaymentInTx(tx, ctx, {
        customerId,
        receivedOn: date,
        method: 'other',
        reference: typeof entity.PaymentRefNum === 'string' ? entity.PaymentRefNum : null,
        amountCents: amountToCents(entity.TotalAmt),
        depositToAccountId: depositKind === 'bank' ? deposit : null,
        memo: 'Brought in from QuickBooks.',
        applications,
      });
      localId = made.id;
      localType = 'payment';
    } else if (change.remote_type === 'Purchase') {
      const paidFrom = await ledgerAccountFor(tx, ctx, ref(entity.AccountRef), null);
      const expenseLines = [];
      for (const line of lines(entity)) {
        if (line.DetailType !== 'AccountBasedExpenseLineDetail')
          throw invalid('This expense has item lines. Make it in Ledger by hand.');
        const detail = (line.AccountBasedExpenseLineDetail ?? {}) as Record<string, unknown>;
        expenseLines.push({
          accountId: await ledgerAccountFor(tx, ctx, ref(detail.AccountRef), null),
          amountCents: amountToCents(line.Amount),
        });
      }
      assertRight(ctx, access, 'expense:submit');
      const saved = await createExpenseInTx(
        tx,
        ctx,
        {
          kind: 'card',
          spentOn: date,
          merchant: refName(entity.EntityRef) ?? 'From QuickBooks',
          paidFromAccountId: paidFrom,
          amountCents: amountToCents(entity.TotalAmt),
          memo: 'Brought in from QuickBooks.',
          lines: expenseLines,
        },
        { submit: { approverId: ctx.userId } },
      );
      // As before, an approval that is refused leaves the expense waiting for approval. It runs in a
      // savepoint, so the refusal does not undo the rest of the bring in.
      if (mayLedger(ctx, access, 'expense:approve'))
        await tx.transaction((step) => approveExpenseInTx(step, ctx, saved.id)).catch(() => undefined);
      localId = saved.id;
      localType = 'expense';
    } else {
      throw invalid('Ledger brings in invoices, bills, payments and expenses.');
    }
  } catch (error) {
    throw asDomainError(error);
  }
  const doc = await buildSyncDoc(tx, ctx, localType, localId);
  await saveObject(tx, ctx, {
    localType,
    localId,
    remoteType: change.remote_type,
    remoteId: change.remote_id,
    syncToken: entity.SyncToken === undefined ? null : String(entity.SyncToken),
    localVersion: 1,
    pushedHash: doc ? hashOf(doc) : null,
    remoteHash: provider.ownedHashOf(change.remote_type, entity),
    status: 'synced',
    label: doc?.label ?? change.label,
    docDate: date,
    lastError: null,
  });
  // It is the same record in both places: nothing goes back to QuickBooks.
  await tx.execute(
    sql`delete from ledger.sync_queue where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and local_type = ${localType} and local_id = ${localId}::uuid`,
  );
  await tx.execute(
    sql`update ledger.remote_changes set status = 'brought_in', brought_in_type = ${localType}, brought_in_id = ${localId}::uuid, decided_by = ${ctx.userId}::uuid, decided_at = now(), updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  await logActivity(tx, ctx, {
    verb: 'sync.brought_in',
    entityType: localType,
    entityId: localId,
    after: { label: change.label, remoteType: change.remote_type, remoteId: change.remote_id },
  });
  return { localType, localId };
}
