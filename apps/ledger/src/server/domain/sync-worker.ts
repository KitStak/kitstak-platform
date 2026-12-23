/**
 * The outbox worker (docs/ledger/SPEC.md 8.5). Runs on each cron tick and right after a post.
 *
 *   1. Claims due rows with `FOR UPDATE SKIP LOCKED` and a 5 minute lease, in dependency order:
 *      documents by date, then payments, then deposits and applications. Setup records (accounts,
 *      customers, vendors, terms, items) are made on the way, before the document that needs them.
 *   2. Builds the record's `SyncDoc`; an unchanged record (same hash of the fields Ledger owns) is
 *      not sent again; a record with a remote id is always an update; a void record is voided (or
 *      deleted where QuickBooks cannot void that type); a record dated before the start date is
 *      skipped because it is already in QuickBooks.
 *   3. Sends with a request id of sha256(org, type, id, version): a retry after a timeout asks for
 *      the same thing and QuickBooks answers with the first result, so it never makes two. A record
 *      changed before that retry takes the first answer, then goes out again under the next version.
 *   4. A stale SyncToken refetches; it only becomes a conflict when the fields Ledger owns differ.
 *   5. Failures retry at 1, 5, 15 and 60 minutes, then every 6 hours; the 8th parks the row with its
 *      error in plain words. A setup record whose number or name QuickBooks already has is matched
 *      when it is the same record, else the row parks at once with the fix. A refused sign in sets
 *      `needs_reconnect` and stops the run.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { buildSyncDoc, itemAccounts } from '@/server/sync/docs';
import { isSyncError, SyncError, type SyncErrorKind } from '@/server/sync/errors';
import { accountClash, partyClash, vendorDisplayName } from '@/server/sync/matching';
import { needsOf, type AccountingProvider, type DocNeeds, type RemoteIds } from '@/server/sync/provider';
import { getProvider } from '@/server/sync/registry';
import { afterFailure, hashOf, LEASE_MINUTES, requestIdFor } from '@/server/sync/rules';
import {
  docRank,
  isDocType,
  type Connection,
  type DocRef,
  type DocType,
  type RemoteRef,
  type SyncDoc,
} from '@/server/sync/types';
import { logActivity } from './activity';
import {
  ASKED,
  ASKED_SEVERAL,
  findObject,
  loadConnection,
  notifySyncManagers,
  openConnection,
  PROVIDER,
  refreshTokens,
  remoteIdsOf,
  saveObject,
  writeExternalRef,
  type ConnectionRow,
  type SyncObjectRow,
} from './sync-core';
import type { DomainContext } from './_shared';

export interface WorkerResult {
  readonly ran: boolean;
  readonly reason: string | null;
  readonly pushed: number;
  readonly voided: number;
  readonly unchanged: number;
  readonly skipped: number;
  readonly failed: number;
  readonly parked: number;
  readonly conflicts: number;
}

const EMPTY: WorkerResult = {
  ran: false,
  reason: null,
  pushed: 0,
  voided: 0,
  unchanged: 0,
  skipped: 0,
  failed: 0,
  parked: 0,
  conflicts: 0,
};

type QueueRow = {
  readonly id: string;
  readonly local_type: string;
  readonly local_id: string;
  readonly attempts: number;
  readonly doc_date: string | null;
  /** The lease this claim took. A settle names it, so a worker that ran past it changes nothing (F-153). */
  readonly lease: string;
  /** The row as claimed. A post that queues the record again meanwhile changes it. */
  readonly seen: string;
};

/** What one claimed row came to. */
type Outcome = 'pushed' | 'voided' | 'unchanged' | 'skipped' | 'conflict';

/** The answers that mean QuickBooks did not take the write. */
const SAID_NO: ReadonlySet<SyncErrorKind> = new Set(['refused', 'duplicate', 'not_found', 'stale']);

/**
 * Whether the answer means nothing was taken. After a lost answer, "that document number is used"
 * (6140) may be about our own first send, so it proves nothing then and stays a visible failure.
 */
const saidNo = (error: SyncError, asked: boolean): boolean =>
  SAID_NO.has(error.kind) && !(asked && error.remoteCode === '6140');

class Session {
  private readonly ids = new Map<string, string>();
  private readonly links = new Map<string, { id: string; type: string }>();
  private customerNames: Set<string> | null = null;
  private items: Map<string, string> | null = null;
  constructor(
    readonly ctx: DomainContext,
    readonly provider: AccountingProvider,
    public conn: Connection,
    readonly connection: ConnectionRow,
  ) {}

  /** Runs a provider call, refreshing the sign in once when QuickBooks asks for it. */
  async call<T>(fn: (conn: Connection) => Promise<T>): Promise<T> {
    try {
      return await fn(this.conn);
    } catch (error) {
      if (!(isSyncError(error) && error.kind === 'auth')) throw error;
      try {
        const tokens = await refreshTokens(this.ctx, this.provider, this.conn);
        this.conn = { ...this.conn, tokens };
        return await fn(this.conn);
      } catch (later) {
        // What the first try saved there stays known, whatever stopped the second.
        if (isSyncError(later)) later.landed ??= error.landed;
        throw later;
      }
    }
  }

  async itemAccountMap(): Promise<Map<string, string>> {
    this.items ??= await itemAccounts(db, this.ctx);
    return this.items;
  }

  private rid(localType: string, localId: string, part = ''): string {
    return requestIdFor(this.ctx.orgId, localType, localId, 1, part);
  }

  /** Every setup record of `needs`, made in QuickBooks where missing. Remote ids by `type:id`. */
  async resolve(needs: DocNeeds): Promise<void> {
    const want = [
      ...[...needs.accounts].map((id) => `account:${id}`),
      ...[...needs.customers].map((id) => `customer:${id}`),
      ...[...needs.vendors].map((id) => `vendor:${id}`),
      ...[...needs.terms].map((id) => `term:${id}`),
      ...needs.saleItems.map((need) =>
        need.kind === 'item' ? `item:${need.itemId}` : `account_item:${need.accountId}`,
      ),
      ...[...needs.taxRates].map((id) => `tax_item:${id}`),
      ...[...needs.badDebtAccounts].map((id) => `bad_debt_item:${id}`),
    ].filter((key) => !this.ids.has(key));
    if (want.length > 0) {
      const known = await remoteIdsOf(db, this.ctx, [...new Set(want.map((key) => key.split(':')[0]!))]);
      for (const key of want) {
        const found = known.get(key);
        if (found) this.ids.set(key, found.remoteId);
      }
    }
    for (const id of needs.accounts) if (!this.ids.has(`account:${id}`)) throw await this.unmappedAccount(id);
    for (const id of needs.customers)
      if (!this.ids.has(`customer:${id}`)) await this.makeParty('customer', id);
    for (const id of needs.vendors) if (!this.ids.has(`vendor:${id}`)) await this.makeParty('vendor', id);
    for (const id of needs.terms) if (!this.ids.has(`term:${id}`)) await this.makeTerm(id);
    for (const need of needs.saleItems) {
      if (need.kind === 'item' && !this.ids.has(`item:${need.itemId}`))
        await this.makeItem('item', need.itemId, need.accountId);
      if (need.kind === 'account_item' && !this.ids.has(`account_item:${need.accountId}`))
        await this.makeItem('account_item', need.accountId, need.accountId);
    }
    if (this.connection.taxMode === 'item_liability') {
      for (const rate of needs.taxRates) if (!this.ids.has(`tax_item:${rate}`)) await this.makeTaxItem(rate);
    } else if (needs.usesTax) await this.makeClearing();
    for (const account of needs.badDebtAccounts)
      if (!this.ids.has(`bad_debt_item:${account}`)) await this.makeItem('bad_debt_item', account, account);
    await this.systemAccounts();
  }

  private async unmappedAccount(accountId: string): Promise<SyncError> {
    const found = await db.execute<{ number: string; name: string }>(
      sql`select number, name from ledger.accounts where org_id = ${this.ctx.orgId}::uuid and id = ${accountId}::uuid`,
    );
    const row = found.rows[0];
    return new SyncError(
      'setup',
      `The account ${row ? `${row.number} ${row.name}` : 'used here'} is not matched to a QuickBooks account yet. Open Match accounts and pick one, or have Ledger create it.`,
    );
  }

  private async makeParty(kind: 'customer' | 'vendor', id: string): Promise<void> {
    let displayName: string;
    let email: string | null;
    let tracks1099 = false;
    if (kind === 'customer') {
      const found = await db.execute<{ name: string; email: string | null }>(
        sql`select c.name, coalesce(p.billing_emails[1], c.contact_email) as email from core.customers c left join ledger.customer_profiles p on p.customer_id = c.id and p.org_id = c.org_id
             where c.org_id = ${this.ctx.orgId}::uuid and c.id = ${id}::uuid`,
      );
      if (!found.rows[0]) throw new SyncError('setup', 'A customer on this record is not in Ledger anymore.');
      displayName = found.rows[0].name;
      email = found.rows[0].email;
    } else {
      const found = await db.execute<{ name: string; email: string | null; tracks: boolean | null }>(
        sql`select v.name, v.email, p.tracks_1099 as tracks from core.vendors v left join ledger.vendor_profiles p on p.vendor_id = v.id and p.org_id = v.org_id where v.org_id = ${this.ctx.orgId}::uuid and v.id = ${id}::uuid`,
      );
      if (!found.rows[0]) throw new SyncError('setup', 'A vendor on this record is not in Ledger anymore.');
      if (!this.customerNames) {
        const names = await db.execute<{ name: string }>(
          sql`select name from core.customers where org_id = ${this.ctx.orgId}::uuid and deleted_at is null`,
        );
        this.customerNames = new Set(names.rows.map((row) => row.name));
      }
      displayName = vendorDisplayName(found.rows[0].name, this.customerNames);
      email = found.rows[0].email;
      tracks1099 = found.rows[0].tracks === true;
    }
    const remoteId = await this.call((conn) =>
      this.provider.createParty(conn, kind, { displayName, email, tracks1099 }, this.rid(kind, id)),
    ).catch(async (error: unknown) => {
      if (!(isSyncError(error) && error.kind === 'duplicate')) throw error;
      // The name is taken there: one of the same kind and name is the match SPEC 8.2 makes; else it parks.
      const sameKind = await this.call((conn) =>
        kind === 'customer'
          ? this.provider.listCustomers(conn, displayName)
          : this.provider.listVendors(conn, displayName),
      );
      const outcome = partyClash(kind, displayName, sameKind);
      if (outcome.kind === 'park')
        throw new SyncError('duplicate', outcome.message, { remoteCode: error.remoteCode });
      return outcome.remoteId;
    });
    // The mapping and the id the rest of KitStak reads are saved together.
    await db.transaction(async (tx) => {
      await saveObject(tx, this.ctx, {
        localType: kind,
        localId: id,
        remoteType: kind === 'customer' ? 'Customer' : 'Vendor',
        remoteId,
        status: 'synced',
        label: displayName,
        pushed: true,
      });
      await writeExternalRef(tx, this.ctx, kind, id, remoteId);
    });
    this.ids.set(`${kind}:${id}`, remoteId);
  }

  private async makeTerm(id: string): Promise<void> {
    const found = await db.execute<{ name: string; days: number | null }>(
      sql`select name, days from ledger.terms where org_id = ${this.ctx.orgId}::uuid and id = ${id}::uuid`,
    );
    const term = found.rows[0];
    if (!term) return;
    const remoteId = await this.call((conn) =>
      this.provider.createTerm(conn, { name: term.name, days: term.days ?? 0 }, this.rid('term', id)),
    );
    await db.transaction(async (tx) => {
      await saveObject(tx, this.ctx, {
        localType: 'term',
        localId: id,
        remoteType: 'Term',
        remoteId,
        status: 'synced',
        label: term.name,
        pushed: true,
      });
      await writeExternalRef(tx, this.ctx, 'term', id, remoteId);
    });
    this.ids.set(`term:${id}`, remoteId);
  }

  private async makeItem(
    kind: 'item' | 'account_item' | 'bad_debt_item',
    localId: string,
    accountId: string,
  ): Promise<void> {
    const account = this.ids.get(`account:${accountId}`);
    if (!account) throw await this.unmappedAccount(accountId);
    let name: string;
    if (kind === 'item') {
      const found = await db.execute<{ name: string }>(
        sql`select name from ledger.items where org_id = ${this.ctx.orgId}::uuid and id = ${localId}::uuid`,
      );
      name = found.rows[0]?.name ?? 'Ledger item';
    } else {
      const found = await db.execute<{ number: string; name: string }>(
        sql`select number, name from ledger.accounts where org_id = ${this.ctx.orgId}::uuid and id = ${accountId}::uuid`,
      );
      const row = found.rows[0];
      name =
        kind === 'bad_debt_item'
          ? `Bad debt ${row?.number ?? ''}`.trim()
          : `Ledger ${row?.number ?? ''} ${row?.name ?? ''}`.trim();
    }
    const remoteId = await this.call((conn) =>
      this.provider.ensureItem(conn, { name, accountId: account }, this.rid(kind, localId)),
    );
    await db.transaction(async (tx) => {
      await saveObject(tx, this.ctx, {
        localType: kind,
        localId,
        remoteType: 'Item',
        remoteId,
        status: 'synced',
        label: name,
        pushed: true,
      });
      if (kind === 'item') await writeExternalRef(tx, this.ctx, 'item', localId, remoteId);
    });
    this.ids.set(`${kind}:${localId}`, remoteId);
  }

  private async makeTaxItem(rateId: string): Promise<void> {
    const found = await db.execute<{ name: string; account_id: string | null; sales_tax: string }>(
      sql`select r.name, r.account_id, (select id from ledger.accounts a where a.org_id = r.org_id and a.system_key = 'sales_tax') as sales_tax from ledger.tax_rates r where r.org_id = ${this.ctx.orgId}::uuid and r.id = ${rateId}::uuid`,
    );
    const rate = found.rows[0];
    if (!rate) throw new SyncError('setup', 'A tax rate on this invoice is not in Ledger anymore.');
    const account = this.ids.get(`account:${rate.account_id ?? rate.sales_tax}`);
    if (!account) throw await this.unmappedAccount(rate.account_id ?? rate.sales_tax);
    const name = `Sales tax: ${rate.name}`;
    const remoteId = await this.call((conn) =>
      this.provider.ensureItem(conn, { name, accountId: account }, this.rid('tax_item', rateId)),
    );
    await saveObject(db, this.ctx, {
      localType: 'tax_item',
      localId: rateId,
      remoteType: 'Item',
      remoteId,
      status: 'synced',
      label: name,
      pushed: true,
    });
    this.ids.set(`tax_item:${rateId}`, remoteId);
  }

  /** clearing_journal: an income account "Sales tax clearing" and its item, made once. */
  private async makeClearing(): Promise<void> {
    if (this.ids.has('clearing:account') && this.ids.has('clearing:item')) return;
    const salesTax = await db.execute<{ id: string }>(
      sql`select id from ledger.accounts where org_id = ${this.ctx.orgId}::uuid and system_key = 'sales_tax'`,
    );
    const anchor = salesTax.rows[0]!.id;
    const known = await remoteIdsOf(db, this.ctx, ['clearing_account', 'clearing_item']);
    let account = known.get(`clearing_account:${anchor}`)?.remoteId;
    if (!account) {
      const spec = { name: 'Sales tax clearing', number: '', type: 'Income', subtype: 'ServiceFeeIncome' };
      account = await this.call((conn) =>
        this.provider.createAccount(conn, spec, this.rid('clearing_account', anchor)),
      ).catch(async (error: unknown) => {
        if (!(isSyncError(error) && error.kind === 'duplicate')) throw error;
        const outcome = accountClash(spec, await this.call((conn) => this.provider.listAccounts(conn)));
        if (outcome.kind === 'park')
          throw new SyncError('duplicate', outcome.message, { remoteCode: error.remoteCode });
        return outcome.remoteId;
      });
      await saveObject(db, this.ctx, {
        localType: 'clearing_account',
        localId: anchor,
        remoteType: 'Account',
        remoteId: account,
        status: 'synced',
        label: 'Sales tax clearing',
        pushed: true,
      });
    }
    let item = known.get(`clearing_item:${anchor}`)?.remoteId;
    if (!item) {
      const acc = account;
      item = await this.call((conn) =>
        this.provider.ensureItem(
          conn,
          { name: 'Sales tax clearing', accountId: acc },
          this.rid('clearing_item', anchor),
        ),
      );
      await saveObject(db, this.ctx, {
        localType: 'clearing_item',
        localId: anchor,
        remoteType: 'Item',
        remoteId: item,
        status: 'synced',
        label: 'Sales tax clearing',
        pushed: true,
      });
    }
    this.ids.set('clearing:account', account);
    this.ids.set('clearing:item', item);
  }

  private async systemAccounts(): Promise<void> {
    if (this.ids.has('system:undeposited') && this.ids.has('system:default_bank')) return;
    const rows = await db.execute<{ system_key: string; remote_id: string | null }>(
      sql`select a.system_key, o.remote_id from ledger.accounts a
            left join ledger.sync_objects o on o.org_id = a.org_id and o.provider = ${PROVIDER} and o.local_type = 'account' and o.local_id = a.id
           where a.org_id = ${this.ctx.orgId}::uuid and a.system_key in ('undeposited', 'default_bank')`,
    );
    for (const row of rows.rows) if (row.remote_id) this.ids.set(`system:${row.system_key}`, row.remote_id);
  }

  async linkOf(ref: DocRef, depth: number): Promise<{ id: string; type: string }> {
    let found = await findObject(db, this.ctx, ref.localType, ref.localId);
    if (!found?.remoteId && depth < 2) {
      // Send what this record points at first (an invoice before its payment).
      await this.sendDoc(ref.localType, ref.localId, depth + 1);
      found = await findObject(db, this.ctx, ref.localType, ref.localId);
    }
    if (!found?.remoteId || !found.remoteType) {
      const doc = await buildSyncDoc(db, this.ctx, ref.localType, ref.localId);
      throw new SyncError(
        'setup',
        `${doc?.label ?? 'A record this points to'} is not in QuickBooks yet. If it came from your old books, match it under "Already in QuickBooks", then send this again.`,
      );
    }
    return { id: found.remoteId, type: found.remoteType };
  }

  remoteIds(): RemoteIds {
    const get = (key: string, what: string): string => {
      const value = this.ids.get(key);
      if (!value) throw new SyncError('setup', `${what} is not set up in QuickBooks yet.`);
      return value;
    };
    const items = this.items ?? new Map<string, string>();
    const links = this.links;
    return {
      account: (id) => get(`account:${id}`, 'An account'),
      customer: (id) => get(`customer:${id}`, 'A customer'),
      vendor: (id) => get(`vendor:${id}`, 'A vendor'),
      term: (id) => this.ids.get(`term:${id}`) ?? null,
      saleItem: (line) =>
        line.itemId && items.get(line.itemId) === line.accountId
          ? get(`item:${line.itemId}`, 'An item')
          : get(`account_item:${line.accountId}`, 'An item'),
      taxItem: (rate) => get(`tax_item:${rate}`, 'A sales tax item'),
      badDebtItem: (account) => get(`bad_debt_item:${account}`, 'The bad debt item'),
      link: (ref) => {
        const found = links.get(`${ref.localType}:${ref.localId}`);
        if (!found) throw new SyncError('setup', 'A linked record is not in QuickBooks yet.');
        return found;
      },
      undepositedAccount: get(
        'system:undeposited',
        'The Payments not deposited yet account (Undeposited Funds)',
      ),
      defaultBankAccount: this.ids.get('system:default_bank') ?? '',
      taxMode: this.connection.taxMode,
      clearingItem: this.ids.get('clearing:item') ?? null,
      clearingAccount: this.ids.get('clearing:account') ?? null,
    };
  }

  /** Sends one record now. Returns what happened. Throws `SyncError` on a failure. */
  async sendDoc(localType: DocType, localId: string, depth = 0): Promise<Outcome> {
    const doc = await buildSyncDoc(db, this.ctx, localType, localId);
    const existing = await findObject(db, this.ctx, localType, localId);
    if (!doc) return 'skipped';
    if (existing?.stopped) return 'skipped';
    if (existing?.status === 'conflict') return 'conflict';
    if (this.connection.startDate && doc.date < this.connection.startDate && !existing?.remoteId) {
      await saveObject(db, this.ctx, {
        localType,
        localId,
        status: 'skipped',
        label: doc.label,
        docDate: doc.date,
        lastError: 'Dated before the start date, so it is already in QuickBooks.',
      });
      return 'skipped';
    }
    let remote: RemoteRef | null =
      existing?.remoteId && existing.remoteType
        ? {
            remoteType: existing.remoteType,
            remoteId: existing.remoteId,
            syncToken: existing.syncToken,
            extra: existing.remoteExtra,
            ownedHash: existing.remoteHash ?? '',
          }
        : null;
    let version = (existing?.localVersion ?? 0) + 1;
    const hash = hashOf(doc);
    // F-176: an earlier send under this version has no answer yet, so QuickBooks may hold what it said.
    const unanswered = existing?.pushedHash?.startsWith(ASKED) ? existing.pushedHash : null;
    if (doc.voided && !unanswered) return this.sendVoid(doc, remote, version, existing);
    if (existing?.status === 'synced' && existing.pushedHash === hash && remote) return 'unchanged';
    if (existing?.status === 'skipped' && existing.remoteId && existing.pushedHash === null) {
      // Already in QuickBooks from the old books (matched in the wizard): only its remote id is used.
      return 'skipped';
    }
    await this.itemAccountMap();
    const needs = needsOf(doc, this.items!);
    await this.resolve(needs);
    for (const link of needs.links)
      this.links.set(`${link.localType}:${link.localId}`, await this.linkOf(link, depth));
    let remoteHash = existing?.remoteHash ?? null;
    if (unanswered && (doc.voided || unanswered !== ASKED + hash)) {
      // The record changed since. Asking again gives the first answer, whatever is sent now, so take the
      // id and token from it and send the record as it is under the next version.
      let first: RemoteRef | null;
      try {
        first = await this.push(doc, remote, remoteHash, version, ASKED_SEVERAL, unanswered);
      } catch (error) {
        if (!doc.voided || !isSyncError(error) || !saidNo(error, true)) throw error;
        // A repeated request id is answered, not refused, so the first send never landed: only the void is left.
        if (!error.landed) return this.sendVoid(doc, remote, version, null);
        await this.savePush(doc, error.landed, version, { status: 'pending', pushedHash: null });
        return this.sendVoid(doc, error.landed, version + 1, null);
      }
      if (!first) return 'conflict';
      await this.savePush(doc, first, version, { status: 'pending', pushedHash: null });
      remote = first;
      remoteHash = first.ownedHash;
      version += 1;
    }
    if (doc.voided) return this.sendVoid(doc, remote, version, null);
    const before = unanswered === ASKED + hash ? unanswered : null;
    const sent = await this.push(doc, remote, remoteHash, version, ASKED + hash, before);
    if (!sent) return 'conflict';
    let ref: RemoteRef = sent;
    if (before) {
      // This may be the first answer again, so look whether someone changed the record there since.
      const current = await this.call((conn) => this.provider.read(conn, sent.remoteType, sent.remoteId));
      if (!current || this.provider.ownedHashOf(ref.remoteType, current) !== ref.ownedHash) {
        await this.savePush(doc, ref, version, { status: 'pending', pushedHash: null });
        await this.markConflict(doc, ref, current, current ? 'changed_in_remote' : 'deleted_in_remote');
        return 'conflict';
      }
      // Something Ledger does not own may have changed there, which moves the token.
      if (current.SyncToken !== undefined) ref = { ...ref, syncToken: String(current.SyncToken) };
    }
    await this.savePush(doc, ref, version, { status: 'synced', pushedHash: hash });
    return 'pushed';
  }

  private async sendVoid(
    doc: SyncDoc,
    remote: RemoteRef | null,
    version: number,
    existing: SyncObjectRow | null,
    retoken = true,
  ): Promise<Outcome> {
    const { localType, localId } = doc;
    if (!remote) {
      await saveObject(db, this.ctx, {
        localType,
        localId,
        status: 'skipped',
        label: doc.label,
        docDate: doc.date,
        lastError: 'Void before it was sent, so nothing went to QuickBooks.',
      });
      return 'skipped';
    }
    if (existing?.pushedHash === 'void') return 'unchanged';
    let done: RemoteRef;
    try {
      done = await this.call((conn) =>
        this.provider.voidDoc(conn, localType, remote, (part) =>
          requestIdFor(this.ctx.orgId, localType, localId, version, part),
        ),
      );
    } catch (error) {
      if (!(isSyncError(error) && error.kind === 'stale' && retoken)) throw error;
      const current = await this.call((conn) => this.provider.read(conn, remote.remoteType, remote.remoteId));
      if (current && this.provider.ownedHashOf(remote.remoteType, current) !== remote.ownedHash) {
        await this.markConflict(doc, remote, current, 'changed_in_remote');
        return 'conflict';
      }
      // Only fields Ledger does not own changed there: void on the new token, saved first so a retry asks the same.
      const fresh: RemoteRef = {
        ...remote,
        syncToken: current?.SyncToken === undefined ? remote.syncToken : String(current.SyncToken),
      };
      await this.savePush(doc, fresh, version, { status: 'pending', pushedHash: null });
      return this.sendVoid(doc, fresh, version + 1, null, false);
    }
    await this.savePush(doc, { ...done, ownedHash: 'void' }, version, {
      status: 'synced',
      pushedHash: 'void',
    });
    return 'voided';
  }

  /**
   * One write under one version. `asked` is saved first, so a lost answer, or a lost worker, leaves a
   * mark that QuickBooks may have taken it. A clear no takes the mark off again; an answer that says
   * nothing about it (sign in, slow down) puts back `before`. Null when it turned into a conflict.
   */
  private async push(
    doc: SyncDoc,
    remote: RemoteRef | null,
    remoteHash: string | null,
    version: number,
    asked: string,
    before: string | null,
  ): Promise<RemoteRef | null> {
    const { localType, localId } = doc;
    const ids = this.remoteIds();
    await saveObject(db, this.ctx, {
      localType,
      localId,
      status: 'pending',
      pushedHash: asked,
      label: doc.label,
      docDate: doc.date,
    });
    try {
      return await this.write(doc, ids, remote, remoteHash, version);
    } catch (error) {
      if (isSyncError(error) && error.kind !== 'network' && !error.landed)
        await saveObject(db, this.ctx, {
          localType,
          localId,
          status: 'pending',
          pushedHash: saidNo(error, before !== null) ? null : before,
        });
      throw error;
    }
  }

  private async write(
    doc: SyncDoc,
    ids: RemoteIds,
    remote: RemoteRef | null,
    remoteHash: string | null,
    version: number,
  ): Promise<RemoteRef | null> {
    const requestId = (part: string) =>
      requestIdFor(this.ctx.orgId, doc.localType, doc.localId, version, part);
    try {
      return await this.call((conn) => this.provider.push(conn, { doc, ids, existing: remote, requestId }));
    } catch (error) {
      if (!(isSyncError(error) && error.kind === 'stale' && remote)) throw error;
      const current = await this.call((conn) => this.provider.read(conn, remote.remoteType, remote.remoteId));
      if (current && this.provider.ownedHashOf(remote.remoteType, current) === remoteHash) {
        // Only fields Ledger does not own changed there (an email sent, a memo): send again on the new token.
        const fresh: RemoteRef = {
          ...remote,
          syncToken: current.SyncToken === undefined ? remote.syncToken : String(current.SyncToken),
        };
        return await this.call((conn) =>
          this.provider.push(conn, {
            doc,
            ids,
            existing: fresh,
            requestId: (part) => requestId(`${part}:retoken`),
          }),
        );
      }
      await this.markConflict(doc, remote, current, current ? 'changed_in_remote' : 'deleted_in_remote');
      return null;
    }
  }

  private async savePush(
    doc: SyncDoc,
    ref: RemoteRef,
    version: number,
    now: { readonly status: 'synced' | 'pending'; readonly pushedHash: string | null },
  ): Promise<void> {
    await saveObject(db, this.ctx, {
      localType: doc.localType,
      localId: doc.localId,
      remoteType: ref.remoteType,
      remoteId: ref.remoteId,
      syncToken: ref.syncToken,
      remoteExtra: ref.extra,
      localVersion: version,
      remoteHash: ref.ownedHash,
      label: doc.label,
      docDate: doc.date,
      lastError: null,
      pushed: true,
      ...now,
    });
  }

  async markConflict(
    doc: SyncDoc,
    remote: RemoteRef,
    current: Record<string, unknown> | null,
    kind: 'changed_in_remote' | 'deleted_in_remote',
  ): Promise<void> {
    const summary = current ? this.provider.summarize(remote.remoteType, current) : null;
    await db.transaction(async (tx) => {
      await saveObject(tx, this.ctx, {
        localType: doc.localType,
        localId: doc.localId,
        status: 'conflict',
        label: doc.label,
        docDate: doc.date,
        lastError:
          kind === 'changed_in_remote'
            ? 'Changed in QuickBooks after Ledger sent it.'
            : 'Deleted in QuickBooks after Ledger sent it.',
      });
      await tx.execute(
        sql`insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, local_type, local_id, remote_sync_token, label, doc_date, amount_cents)
            values (${this.ctx.orgId}::uuid, ${PROVIDER}, ${remote.remoteType}, ${remote.remoteId}, ${kind}, ${JSON.stringify(current ?? {})}::jsonb, ${doc.localType}, ${doc.localId}::uuid,
                    ${current?.SyncToken === undefined ? null : String(current.SyncToken)}, ${doc.label}, ${doc.date}::date, ${summary?.amountCents?.toString() ?? null}::bigint)
            on conflict (org_id, provider, remote_type, remote_id, kind) where status = 'open' do update set payload = excluded.payload, remote_sync_token = excluded.remote_sync_token, seen_at = now(), updated_at = now()`,
      );
      await logActivity(tx, this.ctx, {
        verb: 'sync.conflict',
        entityType: doc.localType,
        entityId: doc.localId,
        after: { label: doc.label, kind },
      });
      await notifySyncManagers(tx, this.ctx, 'sync.conflict', { label: doc.label });
    });
  }
}

/** Opens a worker session, or says why there is none. */
export const openSession = scoped(async function openSession(
  ctx: DomainContext,
  provider: AccountingProvider = getProvider(PROVIDER),
): Promise<{ session: Session | null; reason: string | null }> {
  const connection = await loadConnection(db, ctx);
  if (!connection || connection.status === 'disconnected')
    return { session: null, reason: 'QuickBooks is not connected.' };
  if (connection.status === 'needs_reconnect')
    return { session: null, reason: 'QuickBooks needs to be connected again.' };
  if (connection.status === 'paused') return { session: null, reason: 'Sending is paused.' };
  if (!connection.mappedAt)
    return { session: null, reason: 'Finish matching accounts before anything is sent.' };
  try {
    const conn = await openConnection(ctx, provider);
    return { session: new Session(ctx, provider, conn, connection), reason: null };
  } catch (error) {
    if (isSyncError(error)) return { session: null, reason: error.message };
    throw error;
  }
});

const RANK = sql`case when local_type in ('payment', 'refund', 'bill_payment', 'reimbursement_payment') then 2
                      when local_type in ('deposit', 'credit_application', 'vendor_credit_application', 'write_off') then 3 else 1 end`;

/** Claims due rows for this workspace (FOR UPDATE SKIP LOCKED, 5 minute lease). */
export const claimRows = scoped(async function claimRows(
  ctx: DomainContext,
  limit: number,
): Promise<QueueRow[]> {
  const claimed = await db.execute<QueueRow>(
    sql`update ledger.sync_queue q set claimed_until = now() + make_interval(mins => ${LEASE_MINUTES}), updated_at = now()
         where q.id in (
           select id from ledger.sync_queue
            where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER} and parked_at is null and next_try_at <= now()
              and (claimed_until is null or claimed_until < now())
            order by ${RANK}, doc_date nulls last, created_at
            for update skip locked
            limit ${limit})
        returning q.id, q.local_type, q.local_id, q.attempts, q.doc_date::text, q.claimed_until::text as lease, q.updated_at::text as seen`,
  );
  return [...claimed.rows].sort((a, b) => {
    const rank = (row: QueueRow) => (isDocType(row.local_type) ? docRank(row.local_type) : 9);
    return rank(a) - rank(b) || (a.doc_date ?? '').localeCompare(b.doc_date ?? '');
  });
});

/** The claimed row, while this worker still holds its lease. */
const held = (ctx: DomainContext, row: QueueRow) =>
  sql`org_id = ${ctx.orgId}::uuid and id = ${row.id}::uuid and parked_at is null and claimed_until = ${row.lease}::timestamptz`;

/** Still the version it claimed: no post queued the record again while it was being sent. */
const asClaimed = (ctx: DomainContext, row: QueueRow) =>
  sql`${held(ctx, row)} and updated_at = ${row.seen}::timestamptz`;

/** Lets go of a record queued again during the send, so the newer change goes out from a fresh start. */
async function letGo(tx: Pick<Transaction, 'execute'>, ctx: DomainContext, row: QueueRow): Promise<void> {
  await tx.execute(
    sql`update ledger.sync_queue set claimed_until = null, updated_at = now() where ${held(ctx, row)}`,
  );
}

async function done(ctx: DomainContext, row: QueueRow): Promise<void> {
  const gone = await db.execute(sql`delete from ledger.sync_queue where ${asClaimed(ctx, row)}`);
  if (!gone.rowCount) await letGo(db, ctx, row);
}

/**
 * `lost`: this failure says nothing about the row any more. The lease ran out and another worker has
 * it, or a post queued the record again and the newer change has not been tried.
 */
async function failed(
  ctx: DomainContext,
  row: QueueRow,
  error: unknown,
): Promise<'parked' | 'failed' | 'lost'> {
  const message = isSyncError(error)
    ? error.message
    : 'Something went wrong on our side while sending. Ledger tries again on its own.';
  if (!isSyncError(error)) console.error('[ledger] sync push failed', error);
  const attempts = row.attempts + 1;
  // A clash with a record already in QuickBooks needs a person, so waiting and trying again cannot help: it parks now.
  const step =
    isSyncError(error) && error.kind === 'duplicate' ? ({ park: true } as const) : afterFailure(attempts);
  const doc = isDocType(row.local_type)
    ? await buildSyncDoc(db, ctx, row.local_type, row.local_id).catch(() => null)
    : null;
  const settled = await db.transaction(async (tx) => {
    const set = step.park
      ? sql`parked_at = now()`
      : sql`next_try_at = now() + make_interval(mins => ${step.delayMinutes})`;
    const kept = await tx.execute(
      sql`update ledger.sync_queue set attempts = ${attempts}, ${set}, claimed_until = null, last_error = ${message.slice(0, 1000)}, updated_at = now() where ${asClaimed(ctx, row)}`,
    );
    if (!kept.rowCount) {
      await letGo(tx, ctx, row);
      return false;
    }
    if (step.park) {
      await logActivity(tx, ctx, {
        verb: 'sync.failed',
        entityType: row.local_type,
        entityId: row.local_id,
        after: { error: message, attempts, label: doc?.label ?? null },
      });
      await notifySyncManagers(tx, ctx, 'sync.parked', { label: doc?.label ?? 'A record', error: message });
    }
    await saveObject(tx, ctx, {
      localType: row.local_type,
      localId: row.local_id,
      status: 'failed',
      label: doc?.label ?? null,
      docDate: doc?.date ?? row.doc_date,
      lastError: message,
    });
    return true;
  });
  if (!settled) return 'lost';
  return step.park ? 'parked' : 'failed';
}

async function release(ctx: DomainContext, rows: readonly QueueRow[], delaySeconds = 0): Promise<void> {
  if (rows.length === 0) return;
  await db.execute(
    sql`update ledger.sync_queue set claimed_until = null, next_try_at = now() + make_interval(secs => ${delaySeconds}), updated_at = now()
         where org_id = ${ctx.orgId}::uuid and parked_at is null and (id, claimed_until) in (${sql.join(
           rows.map((row) => sql`(${row.id}::uuid, ${row.lease}::timestamptz)`),
           sql`, `,
         )})`,
  );
}

/** Sends what is due for one workspace. */
export const runSyncWorker = scoped(async function runSyncWorker(
  ctx: DomainContext,
  options: { readonly limit?: number; readonly provider?: AccountingProvider } = {},
): Promise<WorkerResult> {
  const { session, reason } = await openSession(ctx, options.provider);
  if (!session) return { ...EMPTY, reason };
  const rows = await claimRows(ctx, options.limit ?? 50);
  if (rows.length === 0) return { ...EMPTY, ran: true };
  const run = await db.execute<{ id: string }>(
    sql`insert into ledger.sync_runs (org_id, provider) values (${ctx.orgId}::uuid, ${PROVIDER}) returning id`,
  );
  const counts = { pushed: 0, voided: 0, unchanged: 0, skipped: 0, failed: 0, parked: 0, conflicts: 0 };
  const errors: { label: string; error: string }[] = [];
  let stopReason: string | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!isDocType(row.local_type)) {
      await done(ctx, row);
      continue;
    }
    try {
      const outcome = await session.sendDoc(row.local_type, row.local_id);
      if (outcome === 'pushed') counts.pushed += 1;
      else if (outcome === 'voided') counts.voided += 1;
      else if (outcome === 'unchanged') counts.unchanged += 1;
      else if (outcome === 'conflict') counts.conflicts += 1;
      else counts.skipped += 1;
      await done(ctx, row);
    } catch (error) {
      if (isSyncError(error) && error.kind === 'rate_limited') {
        await release(ctx, rows.slice(index), error.retryAfterSeconds ?? 60);
        stopReason = error.message;
        break;
      }
      if (isSyncError(error) && error.kind === 'auth') {
        await release(ctx, rows.slice(index));
        stopReason = error.message;
        await db.transaction((tx) => notifySyncManagers(tx, ctx, 'sync.needs_reconnect', {}));
        break;
      }
      const outcome = await failed(ctx, row, error);
      if (outcome === 'lost') continue;
      if (outcome === 'parked') counts.parked += 1;
      else counts.failed += 1;
      errors.push({
        label: `${row.local_type} ${row.local_id}`,
        error: isSyncError(error) ? error.message : 'Unexpected error',
      });
    }
  }
  await db.execute(
    sql`update ledger.sync_runs set finished_at = now(), pushed = ${counts.pushed + counts.voided}, failed = ${counts.failed + counts.parked}, skipped = ${counts.skipped + counts.unchanged}, errors = ${JSON.stringify(errors.slice(0, 50))}::jsonb, updated_at = now()
         where org_id = ${ctx.orgId}::uuid and id = ${run.rows[0]!.id}::uuid`,
  );
  if (counts.pushed + counts.voided > 0)
    await db.execute(
      sql`update ledger.sync_connections set last_ok_at = now(), last_error = null, updated_at = now() where org_id = ${ctx.orgId}::uuid and provider = ${PROVIDER}`,
    );
  if (counts.pushed + counts.voided > 0) {
    await db.transaction((tx) =>
      logActivity(tx, ctx, {
        verb: 'sync.pushed',
        entityType: 'sync',
        after: { pushed: counts.pushed, voided: counts.voided },
      }),
    );
  }
  return { ran: true, reason: stopReason, ...counts };
});

/**
 * Right after a post (`after()` in the action wrapper): sends what is due when QuickBooks is
 * connected. Cheap when nothing waits; a failure here is logged and left to the next tick.
 */
export const kickSync = scoped(async function kickSync(ctx: DomainContext): Promise<void> {
  try {
    const due = await db.execute(
      sql`select 1 from ledger.sync_queue q join ledger.sync_connections c on c.org_id = q.org_id and c.provider = q.provider
           where q.org_id = ${ctx.orgId}::uuid and q.parked_at is null and q.next_try_at <= now() and c.status = 'connected' and c.mapped_at is not null limit 1`,
    );
    if (due.rows.length > 0) await runSyncWorker(ctx, { limit: 20 });
  } catch (error) {
    console.error(
      '[ledger] sync after a post failed; the tick tries again',
      error instanceof Error ? error.message : error,
    );
  }
});
