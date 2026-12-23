/**
 * QuickBooks Online (docs/ledger/SPEC.md 8): OAuth 2.0, the Accounting API v3, change data capture
 * and the TrialBalance report. HTTP goes through an injected `fetch`, so the tests run every path
 * against recorded QuickBooks answers (`__fixtures__/qbo`) and a test company (`src/test/qbo-sandbox.ts`).
 *
 * Idempotency: every create and update carries `requestid`; QuickBooks answers a repeated request id
 * with the first result, so a retry after a timeout never makes two. A record with a remote id is
 * always an update (Id and SyncToken), never a create.
 *
 * Rate limits (Intuit's published per company limits): at most 500 requests a minute and 10 at once
 * per company. This provider keeps a per company window under `MAX_PER_MINUTE` and `MAX_AT_ONCE`, and
 * a 429 answer becomes a `rate_limited` error carrying Retry-After, which the worker waits out.
 */
import { duplicateFault, SyncError, plainQboFault } from '../errors';
import type { AccountingProvider, PushRequest } from '../provider';
import type {
  Connection,
  DocType,
  RemoteAccount,
  RemoteChange,
  RemoteParty,
  RemoteRef,
  RemoteTerm,
  RemoteTrialBalance,
  SyncDoc,
  Tokens,
} from '../types';
import {
  missingForUpdate,
  ownedHash,
  qboWrites,
  remoteSummary,
  type QboBody,
  type QboEntity,
} from './qbo-map';
import { fiscalYearStart, readTrialBalance, type ReportBalance } from './qbo-report';
import { isoSeconds, parseInstant } from '../rules';

export const QBO_MAX_PER_MINUTE = 500;
export const QBO_MAX_AT_ONCE = 10;
export const QBO_MINOR_VERSION = '75';
/** Change data capture answers for changes in the last 30 days only. */
export const QBO_CDC_DAYS = 30;
/** Exposed for the rate window test. */
export { takeSlot as takeQboSlot };
export const QBO_SCOPE = 'com.intuit.quickbooks.accounting';
const REQUEST_TIMEOUT_MS = 30_000;
const PAGE = 1000;

export const QBO_URLS = {
  authorize: 'https://appcenter.intuit.com/connect/oauth2',
  token: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
  revoke: 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
  sandbox: 'https://sandbox-quickbooks.api.intuit.com',
  production: 'https://quickbooks.api.intuit.com',
} as const;

export interface QboConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly environment: 'sandbox' | 'production';
  readonly fetch?: typeof fetch;
  /** Overrides for tests: the API base and the OAuth endpoints. */
  readonly urls?: Partial<Record<keyof typeof QBO_URLS, string>>;
  /** Test hook: no waiting between calls. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Test hook: false skips the per company window (a test company answers at once). */
  readonly limits?: boolean;
}

/** Per company request window, shared by every provider instance in this process. */
const windows = new Map<string, { stamps: number[]; open: number }>();

async function takeSlot(realm: string, sleep: (ms: number) => Promise<void>): Promise<() => void> {
  let slot = windows.get(realm);
  if (!slot) {
    slot = { stamps: [], open: 0 };
    windows.set(realm, slot);
  }
  for (;;) {
    const now = Date.now();
    slot.stamps = slot.stamps.filter((stamp) => now - stamp < 60_000);
    if (slot.stamps.length < QBO_MAX_PER_MINUTE && slot.open < QBO_MAX_AT_ONCE) break;
    const wait = slot.stamps.length >= QBO_MAX_PER_MINUTE ? 60_000 - (now - slot.stamps[0]!) + 5 : 50;
    await sleep(wait);
  }
  slot.stamps.push(Date.now());
  slot.open += 1;
  const held = slot;
  return () => {
    held.open = Math.max(0, held.open - 1);
  };
}

const ENDPOINT: Record<QboEntity, string> = {
  Invoice: 'invoice',
  CreditMemo: 'creditmemo',
  Payment: 'payment',
  Deposit: 'deposit',
  Bill: 'bill',
  VendorCredit: 'vendorcredit',
  BillPayment: 'billpayment',
  Purchase: 'purchase',
  Transfer: 'transfer',
  JournalEntry: 'journalentry',
};

const isEntity = (value: string): value is QboEntity => value in ENDPOINT;

/** Escapes a value for a QuickBooks query string literal. */
const q = (text: string): string => text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

interface Fault {
  readonly Error?: readonly { readonly Message?: string; readonly Detail?: string; readonly code?: string }[];
  readonly type?: string;
}

export class QboProvider implements AccountingProvider {
  readonly id = 'qbo' as const;
  readonly label = 'QuickBooks Online';
  readonly bringInTypes = ['Invoice', 'Bill', 'Payment', 'Purchase'] as const;
  readonly changeFeedDays = QBO_CDC_DAYS;
  readonly watchedTypes = [
    'Invoice',
    'CreditMemo',
    'Payment',
    'Deposit',
    'Bill',
    'VendorCredit',
    'BillPayment',
    'Purchase',
    'Transfer',
    'JournalEntry',
  ] as const;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly urls: Record<keyof typeof QBO_URLS, string>;

  constructor(private readonly config: QboConfig) {
    this.fetchImpl = config.fetch ?? fetch;
    this.sleep = config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.urls = { ...QBO_URLS, ...config.urls };
  }

  private get apiBase(): string {
    return this.config.environment === 'production' ? this.urls.production : this.urls.sandbox;
  }

  authorizeUrl(state: string): string {
    const url = new URL(this.urls.authorize);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', QBO_SCOPE);
    url.searchParams.set('redirect_uri', this.config.redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
  }

  private async tokenCall(form: Record<string, string>): Promise<Tokens> {
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    let response: Response;
    try {
      response = await this.fetchImpl(this.urls.token, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SyncError('network', 'QuickBooks did not answer in time. Try again in a minute.');
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const reason = String(json.error ?? response.status);
      throw new SyncError(
        'auth',
        reason === 'invalid_grant'
          ? 'QuickBooks no longer accepts this sign in. Connect QuickBooks again.'
          : `QuickBooks refused the sign in (${reason}). Connect QuickBooks again.`,
        { remoteCode: reason },
      );
    }
    const now = Date.now();
    return {
      accessToken: String(json.access_token),
      refreshToken: String(json.refresh_token),
      accessExpiresAt: new Date(now + Number(json.expires_in ?? 3600) * 1000).toISOString(),
      refreshExpiresAt: new Date(
        now + Number(json.x_refresh_token_expires_in ?? 8_726_400) * 1000,
      ).toISOString(),
    };
  }

  /** The realm id rides with the callback; QuickBooks' token answer does not need it. */
  exchangeCode(code: string): Promise<Tokens> {
    return this.tokenCall({ grant_type: 'authorization_code', code, redirect_uri: this.config.redirectUri });
  }

  refresh(conn: Connection): Promise<Tokens> {
    return this.tokenCall({ grant_type: 'refresh_token', refresh_token: conn.tokens.refreshToken });
  }

  async revoke(conn: Connection): Promise<void> {
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    try {
      await this.fetchImpl(this.urls.revoke, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: conn.tokens.refreshToken }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Disconnecting still forgets the tokens here; QuickBooks drops an unused grant on its own.
    }
  }

  /** One API call: rate window, bearer token, timeout, faults in plain words. */
  private async call(
    conn: Connection,
    method: 'GET' | 'POST',
    path: string,
    options: {
      readonly query?: Record<string, string>;
      readonly body?: unknown;
      readonly docDate?: string | null;
    } = {},
  ): Promise<Record<string, unknown>> {
    const url = new URL(`${this.apiBase}/v3/company/${encodeURIComponent(conn.realmId)}/${path}`);
    url.searchParams.set('minorversion', QBO_MINOR_VERSION);
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
    const release = this.config.limits === false ? () => undefined : await takeSlot(conn.realmId, this.sleep);
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${conn.tokens.accessToken}`,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new SyncError('network', 'QuickBooks did not answer in time. Ledger tries again on its own.');
    } finally {
      release();
    }
    if (response.status === 401)
      throw new SyncError('auth', 'QuickBooks asked to sign in again.', { remoteCode: '401' });
    if (response.status === 429) {
      const after = Number(response.headers.get('retry-after') ?? '60');
      throw new SyncError('rate_limited', 'QuickBooks asked Ledger to slow down. It tries again shortly.', {
        remoteCode: '429',
        retryAfterSeconds: Number.isFinite(after) ? after : 60,
      });
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const fault = (json.Fault ?? (json as { fault?: unknown }).fault) as Fault | undefined;
    if (fault || !response.ok) {
      const first = fault?.Error?.[0] ?? {};
      const code = String(first.code ?? response.status);
      if (code === '5010' || /stale object/i.test(first.Message ?? ''))
        throw new SyncError(
          'stale',
          'Someone changed this record in QuickBooks while Ledger was sending it.',
          { remoteCode: code },
        );
      if (code === '3200' || code === '3100' || fault?.type === 'AUTHENTICATION')
        throw new SyncError('auth', 'QuickBooks asked to sign in again.', { remoteCode: code });
      if (code === '610' && method === 'GET')
        throw new SyncError('not_found', 'That record is not in QuickBooks anymore.', { remoteCode: code });
      if (response.status >= 500)
        throw new SyncError(
          'network',
          'QuickBooks had a problem on its side. Ledger tries again on its own.',
          { remoteCode: code },
        );
      const plain = plainQboFault(code, first.Message ?? '', first.Detail ?? '', options.docDate);
      if (duplicateFault(code, first.Message ?? '', first.Detail ?? ''))
        throw new SyncError('duplicate', plain, { remoteCode: code });
      throw new SyncError(code === '610' ? 'not_found' : 'refused', plain, { remoteCode: code });
    }
    return json;
  }

  private async query<T = Record<string, unknown>>(
    conn: Connection,
    entity: string,
    where = '',
  ): Promise<T[]> {
    const out: T[] = [];
    for (let start = 1; ; start += PAGE) {
      const json = await this.call(conn, 'GET', 'query', {
        query: {
          query: `select * from ${entity}${where ? ` where ${where}` : ''} startposition ${start} maxresults ${PAGE}`,
        },
      });
      const rows =
        ((json.QueryResponse as Record<string, unknown> | undefined)?.[entity] as T[] | undefined) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  async companyName(conn: Connection): Promise<string> {
    const json = await this.call(conn, 'GET', `companyinfo/${encodeURIComponent(conn.realmId)}`);
    const info = json.CompanyInfo as { CompanyName?: string; LegalName?: string } | undefined;
    return info?.CompanyName ?? info?.LegalName ?? 'QuickBooks company';
  }

  async listAccounts(conn: Connection): Promise<RemoteAccount[]> {
    const rows = await this.query<Record<string, unknown>>(conn, 'Account', 'Active IN (true, false)');
    return rows.map((row) => ({
      id: String(row.Id),
      name: String(row.FullyQualifiedName ?? row.Name ?? ''),
      number: typeof row.AcctNum === 'string' ? row.AcctNum : null,
      type: String(row.AccountType ?? ''),
      subtype: typeof row.AccountSubType === 'string' ? row.AccountSubType : null,
      active: row.Active !== false,
    }));
  }

  private async parties(
    conn: Connection,
    entity: 'Customer' | 'Vendor',
    search?: string,
  ): Promise<RemoteParty[]> {
    const where = search && search.trim() !== '' ? `DisplayName LIKE '%${q(search.trim())}%'` : '';
    const rows = await this.query<Record<string, unknown>>(conn, entity, where);
    return rows.map((row) => ({
      id: String(row.Id),
      name: String(row.DisplayName ?? ''),
      email: ((row.PrimaryEmailAddr as { Address?: string } | undefined)?.Address ?? null) || null,
      active: row.Active !== false,
    }));
  }

  listCustomers(conn: Connection, search?: string): Promise<RemoteParty[]> {
    return this.parties(conn, 'Customer', search);
  }

  listVendors(conn: Connection, search?: string): Promise<RemoteParty[]> {
    return this.parties(conn, 'Vendor', search);
  }

  async listTerms(conn: Connection): Promise<RemoteTerm[]> {
    const rows = await this.query<Record<string, unknown>>(conn, 'Term');
    return rows.map((row) => ({
      id: String(row.Id),
      name: String(row.Name ?? ''),
      days: typeof row.DueDays === 'number' ? row.DueDays : null,
    }));
  }

  private async create(
    conn: Connection,
    endpoint: string,
    entity: string,
    body: unknown,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    const json = await this.call(conn, 'POST', endpoint, { query: { requestid: requestId }, body });
    return (json[entity] as Record<string, unknown>) ?? {};
  }

  async createAccount(
    conn: Connection,
    spec: { name: string; number: string; type: string; subtype: string },
    requestId: string,
  ): Promise<string> {
    const made = await this.create(
      conn,
      'account',
      'Account',
      {
        Name: spec.name.slice(0, 100),
        AcctNum: spec.number.slice(0, 20),
        AccountType: spec.type,
        AccountSubType: spec.subtype,
      },
      requestId,
    );
    return String(made.Id);
  }

  async createParty(
    conn: Connection,
    kind: 'customer' | 'vendor',
    spec: { displayName: string; email: string | null; tracks1099?: boolean },
    requestId: string,
  ): Promise<string> {
    const body: Record<string, unknown> = {
      DisplayName: spec.displayName.slice(0, 500),
      ...(spec.email ? { PrimaryEmailAddr: { Address: spec.email } } : {}),
    };
    if (kind === 'vendor') body.Vendor1099 = spec.tracks1099 === true;
    const made = await this.create(conn, kind, kind === 'customer' ? 'Customer' : 'Vendor', body, requestId);
    return String(made.Id);
  }

  async createTerm(
    conn: Connection,
    spec: { name: string; days: number },
    requestId: string,
  ): Promise<string> {
    const found = await this.query<Record<string, unknown>>(
      conn,
      'Term',
      `Name = '${q(spec.name.slice(0, 31))}'`,
    );
    if (found[0]) return String(found[0].Id);
    const made = await this.create(
      conn,
      'term',
      'Term',
      { Name: spec.name.slice(0, 31), DueDays: spec.days },
      requestId,
    );
    return String(made.Id);
  }

  async ensureItem(
    conn: Connection,
    spec: { name: string; accountId: string },
    requestId: string,
  ): Promise<string> {
    const name = spec.name.replace(/:/g, ' ').slice(0, 100);
    const found = await this.query<Record<string, unknown>>(conn, 'Item', `Name = '${q(name)}'`);
    if (found[0]) {
      // An item of this name on another account would send the money to the wrong account: never reuse it.
      const account = (found[0].IncomeAccountRef as { value?: unknown } | undefined)?.value;
      if (account !== undefined && String(account) !== spec.accountId)
        throw new SyncError(
          'duplicate',
          `QuickBooks already has an item named ${name} on another income account. Rename that item in QuickBooks, or point it at the account Ledger uses, then send it again.`,
        );
      return String(found[0].Id);
    }
    const made = await this.create(
      conn,
      'item',
      'Item',
      { Name: name, Type: 'Service', IncomeAccountRef: { value: spec.accountId } },
      requestId,
    );
    return String(made.Id);
  }

  remoteTypeOf(doc: SyncDoc): string {
    switch (doc.kind) {
      case 'sale':
        return doc.localType === 'invoice' ? 'Invoice' : 'CreditMemo';
      case 'customer_payment':
        return 'Payment';
      case 'write_off':
        return 'CreditMemo';
      case 'deposit':
        return 'Deposit';
      case 'vendor_doc':
        return doc.localType === 'bill' ? 'Bill' : 'VendorCredit';
      case 'vendor_payment':
        return 'BillPayment';
      case 'purchase':
        return 'Purchase';
      case 'transfer':
        return 'Transfer';
      case 'journal':
        return 'JournalEntry';
    }
  }

  private async write(
    conn: Connection,
    entity: QboEntity,
    body: QboBody,
    existing: { readonly id: string; readonly syncToken: string | null } | null,
    requestId: string,
    docDate: string | null,
  ): Promise<{ id: string; syncToken: string | null; body: QboBody }> {
    if (existing) {
      // A full update without a field QuickBooks requires is refused (fault 2020); say so before sending.
      const missing = missingForUpdate(entity, body);
      if (missing.length > 0)
        throw new SyncError(
          'setup',
          `Ledger could not update this ${entity} in QuickBooks: ${missing.join(', ')} is missing.`,
        );
    }
    const payload = existing
      ? { ...body, Id: existing.id, SyncToken: existing.syncToken ?? '0', sparse: false }
      : body;
    const json = await this.call(conn, 'POST', ENDPOINT[entity], {
      query: { requestid: requestId },
      body: payload,
      docDate,
    });
    const saved = (json[entity] as QboBody | undefined) ?? {};
    return {
      id: String(saved.Id ?? existing?.id ?? ''),
      syncToken: saved.SyncToken === undefined ? null : String(saved.SyncToken),
      body: saved,
    };
  }

  private async remove(
    conn: Connection,
    entity: QboEntity,
    target: { readonly id: string; readonly syncToken: string | null },
    requestId: string,
    operation: 'void' | 'delete',
  ): Promise<string | null> {
    const json = await this.call(conn, 'POST', ENDPOINT[entity], {
      query: { operation, requestid: requestId },
      body: { Id: target.id, SyncToken: target.syncToken ?? '0' },
    });
    const saved = json[entity] as QboBody | undefined;
    return saved?.SyncToken === undefined ? null : String(saved.SyncToken);
  }

  async push(conn: Connection, request: PushRequest): Promise<RemoteRef> {
    const plan = qboWrites(request.doc, request.ids);
    const existing = request.existing;
    const main = await this.write(
      conn,
      plan.main.entity,
      plan.main.body,
      existing ? { id: existing.remoteId, syncToken: existing.syncToken } : null,
      request.requestId('main'),
      request.doc.date,
    );
    const extra: Record<string, { remoteType: string; remoteId: string; syncToken: string | null }> = {};
    const saved: RemoteRef = {
      remoteType: plan.main.entity,
      remoteId: main.id,
      syncToken: main.syncToken,
      extra,
      ownedHash: ownedHash(plan.main.entity, Object.keys(main.body).length > 0 ? main.body : plan.main.body),
    };
    try {
      for (const follow of plan.followups) {
        const body = follow.build(main.id);
        const had = existing?.extra[follow.key] ?? null;
        if (body) {
          const made = await this.write(
            conn,
            follow.entity,
            body,
            had ? { id: had.remoteId, syncToken: had.syncToken } : null,
            request.requestId(follow.key),
            request.doc.date,
          );
          extra[follow.key] = { remoteType: follow.entity, remoteId: made.id, syncToken: made.syncToken };
        } else if (had) {
          await this.remove(
            conn,
            follow.entity,
            { id: had.remoteId, syncToken: had.syncToken },
            request.requestId(`${follow.key}:delete`),
            'delete',
          );
        }
      }
    } catch (error) {
      if (error instanceof SyncError) error.landed = { ...saved, extra: { ...existing?.extra, ...extra } };
      throw error;
    }
    return saved;
  }

  async voidDoc(
    conn: Connection,
    _localType: DocType,
    remote: RemoteRef,
    requestId: (part: string) => string,
  ): Promise<RemoteRef> {
    // What follows the main record goes first: a zero payment must go before the credit memo it applies.
    for (const [key, follow] of Object.entries(remote.extra)) {
      if (!isEntity(follow.remoteType)) continue;
      try {
        await this.remove(
          conn,
          follow.remoteType,
          { id: follow.remoteId, syncToken: follow.syncToken },
          requestId(`${key}:delete`),
          'delete',
        );
      } catch (error) {
        if (!(error instanceof SyncError && error.kind === 'not_found')) throw error;
      }
    }
    if (!isEntity(remote.remoteType))
      throw new SyncError('setup', `Ledger does not know how to void a ${remote.remoteType} in QuickBooks.`);
    const voidable =
      remote.remoteType === 'Invoice' ||
      remote.remoteType === 'Payment' ||
      remote.remoteType === 'BillPayment';
    let token: string | null = remote.syncToken;
    try {
      token = await this.remove(
        conn,
        remote.remoteType,
        { id: remote.remoteId, syncToken: remote.syncToken },
        requestId(voidable ? 'void' : 'delete'),
        voidable ? 'void' : 'delete',
      );
    } catch (error) {
      if (!(error instanceof SyncError && error.kind === 'not_found')) throw error;
    }
    return { ...remote, syncToken: token, extra: {}, ownedHash: 'void' };
  }

  async read(
    conn: Connection,
    remoteType: string,
    remoteId: string,
  ): Promise<Record<string, unknown> | null> {
    const endpoint = isEntity(remoteType) ? ENDPOINT[remoteType] : remoteType.toLowerCase();
    try {
      const json = await this.call(conn, 'GET', `${endpoint}/${encodeURIComponent(remoteId)}`);
      return (json[remoteType] as Record<string, unknown> | undefined) ?? null;
    } catch (error) {
      if (error instanceof SyncError && error.kind === 'not_found') return null;
      throw error;
    }
  }

  async fetchChanges(conn: Connection, since: string, types: readonly string[]): Promise<RemoteChange[]> {
    // QuickBooks reads changedSince only as ISO 8601; Postgres text ("2026-12-02 10:21:47.461-06") is refused.
    const instant = parseInstant(since);
    if (!instant)
      throw new SyncError(
        'setup',
        'Ledger could not tell when it last read changes from QuickBooks. Read changes again, and if it happens again, tell KitStak.',
      );
    const json = await this.call(conn, 'GET', 'cdc', {
      query: { entities: types.join(','), changedSince: isoSeconds(instant) },
    });
    const out: RemoteChange[] = [];
    for (const block of (json.CDCResponse as { QueryResponse?: Record<string, unknown>[] }[] | undefined) ??
      []) {
      for (const response of block.QueryResponse ?? []) {
        for (const [entity, rows] of Object.entries(response)) {
          if (!Array.isArray(rows)) continue;
          for (const row of rows as Record<string, unknown>[]) {
            const meta = row.MetaData as { CreateTime?: string; LastUpdatedTime?: string } | undefined;
            const deleted = row.status === 'Deleted';
            const voided = typeof row.PrivateNote === 'string' && /^Voided/.test(row.PrivateNote);
            const created =
              meta?.CreateTime && meta.LastUpdatedTime && meta.CreateTime === meta.LastUpdatedTime;
            out.push({
              remoteType: entity,
              remoteId: String(row.Id),
              operation: deleted ? 'Delete' : voided ? 'Void' : created ? 'Create' : 'Update',
              changedAt: meta?.LastUpdatedTime ?? null,
              entity: deleted ? null : row,
            });
          }
        }
      }
    }
    return out;
  }

  /**
   * Balances per account as of `endDate` from one TrialBalance report, debits positive. QuickBooks
   * reads the report period from start_date and end_date together; with only one of them it falls
   * back to its default period (this fiscal year to date), which is why both are always sent. The
   * period starts on the first day of the fiscal year holding `endDate`, so balance sheet accounts
   * read their balance at `endDate` and income and expense accounts the fiscal year to date.
   */
  private async balances(
    conn: Connection,
    endDate: string,
    fiscalYearStartMonth: number,
  ): Promise<Map<string, ReportBalance>> {
    const json = await this.call(conn, 'GET', 'reports/TrialBalance', {
      query: {
        start_date: fiscalYearStart(endDate, fiscalYearStartMonth),
        end_date: endDate,
        accounting_method: 'Accrual',
      },
    });
    return readTrialBalance(json);
  }

  /**
   * Movement per account in [from, to]: the balance at `to` less the balance the day before `from`.
   * Income and expense accounts start again each fiscal year, so when `from` is the first day of the
   * fiscal year their movement is the balance at `to`.
   */
  async trialBalance(
    conn: Connection,
    from: string,
    to: string,
    options: { readonly fiscalYearStartMonth: number },
  ): Promise<RemoteTrialBalance> {
    const accounts = await this.listAccounts(conn);
    const kinds = new Map(accounts.map((row) => [row.id, row.type]));
    const dayBefore = new Date(`${from}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const before = dayBefore.toISOString().slice(0, 10);
    const [end, start] = [
      await this.balances(conn, to, options.fiscalYearStartMonth),
      await this.balances(conn, before, options.fiscalYearStartMonth),
    ];
    const yearStarts = fiscalYearStart(from, options.fiscalYearStartMonth) === from;
    const pl = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
    const ids = new Set([...end.keys(), ...start.keys()]);
    const out: { id: string; name: string; netCents: bigint }[] = [];
    for (const id of ids) {
      const a = end.get(id);
      const b = start.get(id);
      const isPl = pl.has(kinds.get(id) ?? '');
      const net = (a?.cents ?? BigInt(0)) - (isPl && yearStarts ? BigInt(0) : (b?.cents ?? BigInt(0)));
      out.push({ id, name: a?.name ?? b?.name ?? id, netCents: net });
    }
    return { from, to, accounts: out };
  }

  async findByNumber(
    conn: Connection,
    kind: 'invoice' | 'bill',
    number: string,
  ): Promise<{ id: string; syncToken: string | null; hash: string } | null> {
    const entity = kind === 'invoice' ? 'Invoice' : 'Bill';
    const rows = await this.query<Record<string, unknown>>(
      conn,
      entity,
      `DocNumber = '${q(number.slice(0, 21))}'`,
    );
    const row = rows[0];
    return row
      ? {
          id: String(row.Id),
          syncToken: row.SyncToken === undefined ? null : String(row.SyncToken),
          hash: ownedHash(entity, row),
        }
      : null;
  }

  ownedHashOf(remoteType: string, entity: Record<string, unknown>): string {
    return ownedHash(remoteType, entity);
  }

  summarize(remoteType: string, entity: Record<string, unknown>) {
    return remoteSummary(remoteType, entity);
  }
}
