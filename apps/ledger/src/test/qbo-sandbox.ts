/**
 * A QuickBooks Online test company in memory, for the sync tests (docs/ledger/SPEC.md 14 "Sync
 * tests"). It answers the same HTTP calls `QboProvider` makes, in Intuit's documented JSON shapes
 * (the recorded answers in `src/server/sync/providers/__fixtures__/qbo` show them): OAuth tokens,
 * company info, queries, create, sparse or full update with SyncToken, void and delete, read, change
 * data capture and the TrialBalance report. Like QuickBooks it:
 *   - answers a repeated `requestid` with the first result (so a retry never makes two);
 *   - refuses an update with a stale SyncToken (fault 5010);
 *   - refuses a new account, item, customer or vendor whose name is taken (fault 6240), and a new
 *     account whose AcctNum another account uses (business validation fault 6000);
 *   - refuses a full update without a field QuickBooks requires, and a Deposit update without
 *     DepositToAccountRef even when sparse (fault 2020, as a live sandbox answered);
 *   - reads `changedSince` only as ISO 8601 and only for the last 30 days, refusing anything else with
 *     the fault a live sandbox answered to Postgres text;
 *   - works out its trial balance from the objects it holds, posting each as QuickBooks does, for the
 *     period start_date and end_date name together (either one alone falls back to this fiscal year
 *     to date, as QuickBooks does), in sections with Debit and Credit columns.
 * Knobs let a test force a timeout after the write landed, a 429, a 401, or a refusal.
 */
import { missingForUpdate, qboEffects, type QboBody, type QboEntity } from '@/server/sync/providers/qbo-map';
import { QboProvider } from '@/server/sync/providers/qbo';

type Row = Record<string, unknown> & { Id: string; SyncToken: string };

const ENTITIES: Record<string, string> = {
  invoice: 'Invoice',
  creditmemo: 'CreditMemo',
  payment: 'Payment',
  deposit: 'Deposit',
  bill: 'Bill',
  vendorcredit: 'VendorCredit',
  billpayment: 'BillPayment',
  purchase: 'Purchase',
  transfer: 'Transfer',
  journalentry: 'JournalEntry',
  account: 'Account',
  customer: 'Customer',
  vendor: 'Vendor',
  item: 'Item',
  term: 'Term',
};
/** Required even on a sparse update. */
const SPARSE_REQUIRED: Readonly<Record<string, readonly string[]>> = { Deposit: ['DepositToAccountRef'] };
const TRANSACTIONS = [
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
];

export interface SandboxFailure {
  readonly kind: 'timeout_after_write' | 'timeout' | 'rate_limited' | 'unauthorized' | 'fault' | 'server';
  readonly code?: string;
  readonly message?: string;
  /** Only calls whose path includes this. */
  readonly match?: string;
}

export class QboSandbox {
  readonly realmId: string;
  companyName: string;
  readonly tables = new Map<string, Map<string, Row>>();
  readonly requests: { method: string; path: string; requestId: string | null }[] = [];
  private readonly answered = new Map<string, unknown>();
  private readonly failures: SandboxFailure[] = [];
  private nextId = 100;
  private clock = Date.now();
  accessToken = 'access-1';
  refreshToken = 'refresh-1';
  refuseRefresh = false;

  constructor(realmId = '9130350000000001', companyName = 'Sandbox Company US 1') {
    this.realmId = realmId;
    this.companyName = companyName;
    for (const entity of Object.values(ENTITIES)) this.tables.set(entity, new Map());
    // The accounts every QuickBooks company has.
    this.seedAccount('Accounts Receivable (A/R)', 'Accounts Receivable', 'AccountsReceivable');
    this.seedAccount('Accounts Payable (A/P)', 'Accounts Payable', 'AccountsPayable');
    this.seedAccount('Undeposited Funds', 'Other Current Asset', 'UndepositedFunds');
    this.seedAccount('Retained Earnings', 'Equity', 'RetainedEarnings');
    this.seedTerm('Net 30', 30);
  }

  private stamp(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  private id(): string {
    this.nextId += 1;
    return String(this.nextId);
  }

  seedAccount(name: string, type: string, subtype: string, number: string | null = null): string {
    const id = this.id();
    const now = this.stamp();
    this.tables.get('Account')!.set(id, {
      Id: id,
      SyncToken: '0',
      Name: name,
      FullyQualifiedName: name,
      AcctNum: number ?? undefined,
      AccountType: type,
      AccountSubType: subtype,
      Active: true,
      MetaData: { CreateTime: now, LastUpdatedTime: now },
    });
    return id;
  }

  seedTerm(name: string, days: number): string {
    const id = this.id();
    this.tables.get('Term')!.set(id, { Id: id, SyncToken: '0', Name: name, DueDays: days, Active: true });
    return id;
  }

  seedParty(entity: 'Customer' | 'Vendor', name: string, email: string | null = null): string {
    const id = this.id();
    this.tables.get(entity)!.set(id, {
      Id: id,
      SyncToken: '0',
      DisplayName: name,
      PrimaryEmailAddr: email ? { Address: email } : undefined,
      Active: true,
    });
    return id;
  }

  accountId(name: string): string {
    return [...this.tables.get('Account')!.values()].find((row) => row.Name === name)!.Id;
  }

  /** Queue a failure for the next matching call. */
  fail(failure: SandboxFailure): void {
    this.failures.push(failure);
  }

  count(entity: string, live = true): number {
    return [...this.tables.get(entity)!.values()].filter(
      (row) => !live || (row.status !== 'Deleted' && row.Voided !== true),
    ).length;
  }

  rows(entity: string): Row[] {
    return [...this.tables.get(entity)!.values()];
  }

  /** Someone changes a record in QuickBooks (a person, not Ledger). */
  editInQuickBooks(entity: string, id: string, patch: Record<string, unknown>): Row {
    const row = this.tables.get(entity)!.get(id)!;
    const next: Row = this.finish(entity, {
      ...row,
      ...patch,
      SyncToken: String(Number(row.SyncToken) + 1),
      MetaData: { ...(row.MetaData as object), LastUpdatedTime: this.stamp() },
    });
    this.tables.get(entity)!.set(id, next);
    return next;
  }

  deleteInQuickBooks(entity: string, id: string): void {
    const row = this.tables.get(entity)!.get(id)!;
    this.tables.get(entity)!.set(id, {
      ...row,
      status: 'Deleted',
      SyncToken: String(Number(row.SyncToken) + 1),
      MetaData: { ...(row.MetaData as object), LastUpdatedTime: this.stamp() },
    });
  }

  /** Someone enters a record straight in QuickBooks. */
  makeInQuickBooks(entity: string, body: Record<string, unknown>): Row {
    const id = this.id();
    const now = this.stamp();
    const row: Row = { ...body, Id: id, SyncToken: '0', MetaData: { CreateTime: now, LastUpdatedTime: now } };
    if (entity === 'Invoice' || entity === 'Bill' || entity === 'Purchase') row.TotalAmt = this.lineSum(row);
    this.tables.get(entity)!.set(id, row);
    return row;
  }

  private lineSum(row: Record<string, unknown>): number {
    const lines = (row.Line as { Amount?: number; DetailType?: string }[] | undefined) ?? [];
    return (
      Math.round(
        lines
          .filter((line) => line.DetailType !== 'SubTotalLineDetail')
          .reduce((sum, line) => sum + (line.Amount ?? 0), 0) * 100,
      ) / 100
    );
  }

  now(): string {
    return new Date(this.clock).toISOString();
  }

  private fault(status: number, code: string, message: string, detail = ''): Response {
    return Response.json(
      {
        Fault: { Error: [{ Message: message, Detail: detail, code }], type: 'ValidationFault' },
        time: this.now(),
      },
      { status },
    );
  }

  private required(element: string): Response {
    return Response.json(
      {
        Fault: {
          Error: [
            {
              Message: 'Required param missing, need to supply the required value for the API',
              Detail: `Required parameter ${element} is missing in the request`,
              code: '2020',
              element,
            },
          ],
          type: 'ValidationFault',
        },
        time: this.now(),
      },
      { status: 400 },
    );
  }

  private takeFailure(path: string): SandboxFailure | null {
    const index = this.failures.findIndex((failure) => !failure.match || path.includes(failure.match));
    if (index < 0) return null;
    return this.failures.splice(index, 1)[0]!;
  }

  /** The `fetch` the provider uses. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.pathname.endsWith('/tokens/bearer')) return this.token(String(init?.body ?? ''));
    if (url.pathname.endsWith('/tokens/revoke')) return new Response(null, { status: 200 });
    const auth = new Headers(init?.headers).get('authorization');
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+\//, '');
    const requestId = url.searchParams.get('requestid');
    this.requests.push({
      method,
      path: `${path}${url.searchParams.get('operation') ? `?${url.searchParams.get('operation')}` : ''}`,
      requestId,
    });
    const failure = this.takeFailure(path);
    if (failure?.kind === 'timeout') throw new DOMException('The operation timed out.', 'TimeoutError');
    if (failure?.kind === 'rate_limited')
      return new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
    if (failure?.kind === 'unauthorized') return new Response('{}', { status: 401 });
    if (failure?.kind === 'server') return this.fault(503, '10000', 'Service unavailable');
    if (failure?.kind === 'fault')
      return this.fault(
        400,
        failure.code ?? '6000',
        failure.message ?? 'A business validation error has occurred',
        failure.message ?? '',
      );
    if (auth !== `Bearer ${this.accessToken}`) return new Response('{}', { status: 401 });
    if (requestId && this.answered.has(`${path}|${requestId}`)) {
      if (failure?.kind === 'timeout_after_write')
        throw new DOMException('The operation timed out.', 'TimeoutError');
      return Response.json(this.answered.get(`${path}|${requestId}`));
    }
    const answer = this.route(method, path, url, init?.body ? JSON.parse(String(init.body)) : null);
    if (answer instanceof Response) return answer;
    if (requestId) this.answered.set(`${path}|${requestId}`, answer);
    if (failure?.kind === 'timeout_after_write')
      throw new DOMException('The operation timed out.', 'TimeoutError');
    return Response.json(answer);
  };

  private token(form: string): Response {
    const params = new URLSearchParams(form);
    if (params.get('grant_type') === 'refresh_token') {
      if (this.refuseRefresh || params.get('refresh_token') !== this.refreshToken)
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
    } else if (params.get('code') !== 'good-code')
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const n = Number(this.accessToken.split('-')[1]) + 1;
    this.accessToken = `access-${n}`;
    this.refreshToken = `refresh-${n}`;
    return Response.json({
      access_token: this.accessToken,
      refresh_token: this.refreshToken,
      token_type: 'bearer',
      expires_in: 3600,
      x_refresh_token_expires_in: 8726400,
    });
  }

  private route(method: string, path: string, url: URL, body: Record<string, unknown> | null): unknown {
    if (method === 'GET' && path.startsWith('companyinfo/'))
      return { CompanyInfo: { CompanyName: this.companyName, Id: '1' }, time: this.now() };
    if (method === 'GET' && path === 'query') return this.query(url.searchParams.get('query') ?? '');
    if (method === 'GET' && path === 'cdc')
      return this.cdc(url.searchParams.get('entities') ?? '', url.searchParams.get('changedSince') ?? '');
    if (method === 'GET' && path === 'reports/TrialBalance') return this.trialBalance(url.searchParams);
    const [endpoint, id] = path.split('/');
    const entity = ENTITIES[endpoint ?? ''];
    if (!entity) return this.fault(400, '4000', 'Unsupported operation');
    if (method === 'GET') {
      const row = this.tables.get(entity)!.get(id ?? '');
      if (!row || row.status === 'Deleted')
        return this.fault(
          400,
          '610',
          'Object Not Found',
          'Object Not Found : Something you are trying to use has been made inactive or deleted.',
        );
      return { [entity]: row, time: this.now() };
    }
    return this.write(entity, url.searchParams.get('operation'), body ?? {});
  }

  private write(entity: string, operation: string | null, body: Record<string, unknown>): unknown {
    const table = this.tables.get(entity)!;
    const now = this.stamp();
    if (body.Id !== undefined) {
      const current = table.get(String(body.Id));
      if (!current || current.status === 'Deleted')
        return this.fault(
          400,
          '610',
          'Object Not Found',
          'Object Not Found : Something you are trying to use has been made inactive or deleted.',
        );
      if (String(body.SyncToken) !== current.SyncToken)
        return this.fault(
          400,
          '5010',
          'Stale Object Error',
          'You and someone else are editing the same thing.',
        );
      const token = String(Number(current.SyncToken) + 1);
      if (operation === 'delete') {
        table.set(current.Id, {
          ...current,
          status: 'Deleted',
          SyncToken: token,
          MetaData: { ...(current.MetaData as object), LastUpdatedTime: now },
        });
        return { [entity]: { Id: current.Id, status: 'Deleted', domain: 'QBO' }, time: now };
      }
      if (operation === 'void') {
        const voided = {
          ...current,
          Voided: true,
          PrivateNote: `Voided${current.PrivateNote ? ` ${String(current.PrivateNote)}` : ''}`,
          TotalAmt: 0,
          Line: [],
          SyncToken: token,
          MetaData: { ...(current.MetaData as object), LastUpdatedTime: now },
        };
        table.set(current.Id, voided);
        return { [entity]: voided, time: now };
      }
      const missing =
        body.sparse === true
          ? (SPARSE_REQUIRED[entity] ?? []).filter(
              (field) => body[field] === undefined || body[field] === null,
            )
          : TRANSACTIONS.includes(entity)
            ? missingForUpdate(entity as QboEntity, body)
            : [];
      if (missing.length > 0) return this.required(missing[0]!);
      const updated = this.finish(entity, {
        ...(body.sparse ? current : {}),
        ...body,
        Id: current.Id,
        SyncToken: token,
        MetaData: { ...(current.MetaData as object), LastUpdatedTime: now },
      });
      delete (updated as Record<string, unknown>).sparse;
      table.set(current.Id, updated);
      return { [entity]: updated, time: now };
    }
    // A deposit or journal entry with nothing on it is refused.
    if ((entity === 'Deposit' || entity === 'JournalEntry') && !(body.Line as unknown[] | undefined)?.length)
      return this.required('Line');
    if (entity === 'Item' || entity === 'Account' || entity === 'Customer' || entity === 'Vendor') {
      const nameKey = entity === 'Customer' || entity === 'Vendor' ? 'DisplayName' : 'Name';
      const taken = ['Customer', 'Vendor'].includes(entity)
        ? [...this.tables.get('Customer')!.values(), ...this.tables.get('Vendor')!.values()]
        : [...table.values()];
      if (taken.some((row) => String(row[nameKey]).toLowerCase() === String(body[nameKey]).toLowerCase()))
        return this.fault(400, '6240', 'Duplicate Name Exists Error', 'The name supplied already exists.');
    }
    // An account number is unique across the chart, inactive accounts included (the live sandbox answered this way).
    const acctNum = typeof body.AcctNum === 'string' ? body.AcctNum.trim() : '';
    if (
      entity === 'Account' &&
      acctNum !== '' &&
      [...table.values()].some((row) => String(row.AcctNum ?? '').trim() === acctNum)
    )
      return this.fault(
        400,
        '6000',
        'A business validation error has occurred while processing your request',
        'Business Validation Error: Another account is already using this number. Please use a different number.',
      );
    const id = this.id();
    const row = this.finish(entity, {
      ...body,
      Id: id,
      SyncToken: '0',
      MetaData: { CreateTime: now, LastUpdatedTime: now },
    });
    if (entity === 'Account') row.FullyQualifiedName = row.Name;
    if (
      entity === 'Item' ||
      entity === 'Account' ||
      entity === 'Customer' ||
      entity === 'Vendor' ||
      entity === 'Term'
    )
      row.Active = true;
    table.set(id, row);
    return { [entity]: row, time: now };
  }

  /** What QuickBooks adds to a saved transaction: totals and the subtotal line. */
  private finish(entity: string, row: Record<string, unknown>): Row {
    const out = { ...row } as Row;
    if (
      ['Invoice', 'CreditMemo', 'Bill', 'VendorCredit', 'Purchase', 'JournalEntry', 'Deposit'].includes(
        entity,
      )
    ) {
      const lines = ((out.Line as Record<string, unknown>[] | undefined) ?? []).filter(
        (line) => line.DetailType !== 'SubTotalLineDetail',
      );
      if (entity !== 'JournalEntry')
        out.TotalAmt = Math.round(lines.reduce((sum, line) => sum + Number(line.Amount ?? 0), 0) * 100) / 100;
      out.Line =
        entity === 'Invoice' || entity === 'CreditMemo'
          ? [
              ...lines.map((line, index) => ({ ...line, Id: String(index + 1), LineNum: index + 1 })),
              { DetailType: 'SubTotalLineDetail', Amount: out.TotalAmt, SubTotalLineDetail: {} },
            ]
          : lines;
      if (entity === 'Invoice') out.Balance = out.TotalAmt;
    }
    return out;
  }

  private query(text: string): unknown {
    const match = /select \* from (\w+)(?: where (.*?))? startposition (\d+) maxresults (\d+)/i.exec(text);
    if (!match) return this.fault(400, '4000', 'Error parsing query');
    const entity = match[1]!;
    const where = match[2] ?? '';
    const start = Number(match[3]);
    const size = Number(match[4]);
    let rows = [...(this.tables.get(entity)?.values() ?? [])].filter((row) => row.status !== 'Deleted');
    if (!/Active IN/i.test(where)) rows = rows.filter((row) => row.Active !== false);
    const eq = /(\w+) = '((?:[^'\\]|\\.)*)'/.exec(where);
    if (eq) rows = rows.filter((row) => String(row[eq[1]!] ?? '') === eq[2]!.replace(/\\(.)/g, '$1'));
    const like = /(\w+) LIKE '%((?:[^'\\]|\\.)*)%'/.exec(where);
    if (like)
      rows = rows.filter((row) =>
        String(row[like[1]!] ?? '')
          .toLowerCase()
          .includes(like[2]!.replace(/\\(.)/g, '$1').toLowerCase()),
      );
    const page = rows.slice(start - 1, start - 1 + size);
    return {
      QueryResponse: page.length > 0 ? { [entity]: page, startPosition: start, maxResults: page.length } : {},
      time: this.now(),
    };
  }

  private cdc(entities: string, since: string): unknown {
    // Like QuickBooks: only ISO 8601 is read, and only the last 30 days are kept. Both refusals carry the text a live sandbox answered.
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(since);
    // The 30 days count on the wall clock, as QuickBooks' own servers do (the stamp clock here runs ahead for ordering).
    if (!iso || Date.parse(since) < Date.now() - 30 * 86_400_000)
      return this.fault(
        400,
        '10000',
        'An application error has occurred while processing your request',
        `Property Name:cdc with changedSince date ${since} which is older than fixed days specified is unsupported or invalid`,
      );
    const blocks: Record<string, unknown>[] = [];
    for (const entity of entities.split(',')) {
      const rows = [...(this.tables.get(entity)?.values() ?? [])].filter(
        (row) =>
          Date.parse(
            String((row.MetaData as { LastUpdatedTime?: string } | undefined)?.LastUpdatedTime ?? ''),
          ) >= Date.parse(since),
      );
      if (rows.length > 0)
        blocks.push({
          [entity]: rows.map((row) =>
            row.status === 'Deleted' ? { Id: row.Id, status: 'Deleted', MetaData: row.MetaData } : row,
          ),
          startPosition: 1,
          maxResults: rows.length,
        });
    }
    return { CDCResponse: [{ QueryResponse: blocks }], time: this.now() };
  }

  /**
   * The TrialBalance report for start_date to end_date: balance sheet accounts at end_date, income and
   * expense accounts from the start of the fiscal year (1 January here) holding end_date. Without both
   * dates QuickBooks uses its default period, this fiscal year to date. Rows come in a section per
   * account type inside a section per statement, then the grand total, as Intuit documents reports.
   */
  private trialBalance(params: URLSearchParams): unknown {
    const accounts = this.tables.get('Account')!;
    const items = this.tables.get('Item')!;
    const ar = this.accountId('Accounts Receivable (A/R)');
    const ap = this.accountId('Accounts Payable (A/P)');
    const uf = this.accountId('Undeposited Funds');
    const today = this.now().slice(0, 10);
    const given = params.get('start_date') && params.get('end_date');
    const startDate = given ? params.get('start_date')! : `${today.slice(0, 4)}-01-01`;
    const endDate = given ? params.get('end_date')! : today;
    const yearStart = `${endDate.slice(0, 4)}-01-01`;
    const pl = new Set(['Income', 'Other Income', 'Expense', 'Other Expense', 'Cost of Goods Sold']);
    const totals = new Map<string, bigint>();
    for (const entity of TRANSACTIONS) {
      for (const row of this.tables.get(entity)!.values()) {
        if (row.status === 'Deleted' || row.Voided === true) continue;
        const date = String(row.TxnDate ?? '');
        if (date > endDate) continue;
        const effects = qboEffects(entity, row as QboBody, {
          itemAccount: (id) =>
            String((items.get(id)?.IncomeAccountRef as { value?: string } | undefined)?.value ?? ''),
          arAccount: ar,
          apAccount: ap,
          undepositedAccount: uf,
        });
        for (const [account, cents] of effects) {
          if (pl.has(String(accounts.get(account)?.AccountType)) && date < yearStart) continue;
          totals.set(account, (totals.get(account) ?? BigInt(0)) + cents);
        }
      }
    }
    const money = (cents: bigint) =>
      cents === BigInt(0) ? '' : `${cents / BigInt(100)}.${String(cents % BigInt(100)).padStart(2, '0')}`;
    const dataRow = (id: string, cents: bigint) => ({
      type: 'Data',
      ColData: [
        { value: String(accounts.get(id)?.Name ?? id), id },
        { value: cents > BigInt(0) ? money(cents) : '' },
        { value: cents < BigInt(0) ? money(-cents) : '' },
      ],
    });
    /** Debits (side 1) or credits (side -1) of `list`, as a positive amount. */
    const sum = (list: [string, bigint][], side: 1 | -1) =>
      list.reduce(
        (acc, [, cents]) =>
          acc +
          (side === 1 ? (cents > BigInt(0) ? cents : BigInt(0)) : cents < BigInt(0) ? -cents : BigInt(0)),
        BigInt(0),
      );
    const section = (title: string, list: [string, bigint][], rows: unknown[]) => ({
      type: 'Section',
      Header: { ColData: [{ value: title }, { value: '' }, { value: '' }] },
      Rows: { Row: rows },
      Summary: {
        ColData: [
          { value: `Total ${title}` },
          { value: money(sum(list, 1)) },
          { value: money(sum(list, -1)) },
        ],
      },
    });
    const live = [...totals.entries()].filter(([, cents]) => cents !== BigInt(0));
    const statement = (title: string, keep: (type: string) => boolean) => {
      const list = live.filter(([id]) => keep(String(accounts.get(id)?.AccountType ?? '')));
      const types = [...new Set(list.map(([id]) => String(accounts.get(id)?.AccountType ?? 'Other')))];
      return section(
        title,
        list,
        types.map((type) => {
          const inner = list.filter(([id]) => String(accounts.get(id)?.AccountType ?? 'Other') === type);
          return section(
            type,
            inner,
            inner.map(([id, cents]) => dataRow(id, cents)),
          );
        }),
      );
    };
    return {
      Header: {
        ReportName: 'TrialBalance',
        StartPeriod: startDate,
        EndPeriod: endDate,
        ReportBasis: 'Accrual',
        Currency: 'USD',
        Option: [{ Name: 'NoReportData', Value: String(live.length === 0) }],
      },
      Columns: {
        Column: [
          { ColTitle: '', ColType: 'Account' },
          { ColTitle: 'Debit', ColType: 'Money' },
          { ColTitle: 'Credit', ColType: 'Money' },
        ],
      },
      Rows: {
        Row: [
          statement('Balance sheet', (type) => !pl.has(type)),
          statement('Profit and loss', (type) => pl.has(type)),
          {
            type: 'Section',
            group: 'GrandTotal',
            Summary: {
              ColData: [{ value: 'TOTAL' }, { value: money(sum(live, 1)) }, { value: money(sum(live, -1)) }],
            },
          },
        ],
      },
    };
  }

  /** A provider pointed at this company. */
  provider(): QboProvider {
    return new QboProvider({
      clientId: 'test-client',
      clientSecret: 'test-secret',
      redirectUri: 'http://localhost:3700/api/v1/oauth/qbo/callback',
      environment: 'sandbox',
      fetch: this.fetch,
      urls: {
        sandbox: 'https://sandbox.test',
        token: 'https://oauth.test/oauth2/v1/tokens/bearer',
        revoke: 'https://oauth.test/v2/oauth2/tokens/revoke',
      },
      sleep: async () => undefined,
      limits: false,
    });
  }
}
