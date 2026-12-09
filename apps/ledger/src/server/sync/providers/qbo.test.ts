/**
 * The QuickBooks Online provider against recorded answers (`__fixtures__/qbo`, SPEC 14 "Sync
 * tests"): the sign in, lists, a create with its request id, an update with Id and SyncToken, void and
 * delete, the stale SyncToken, a closed period and a lost sign in in plain words, 429 with
 * Retry-After, a timeout, change data capture, the trial balance as movement for a month, and both
 * webhook shapes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWebhook } from '@/server/domain/sync-remote';
import { SyncError } from '../errors';
import type { Connection, SyncDoc } from '../types';
import { QboProvider, QBO_MAX_AT_ONCE, QBO_MAX_PER_MINUTE, takeQboSlot } from './qbo';
import { ownedHash, qboWrites, updateCarry, type QboEntity, type QboRefs } from './qbo-map';
import { fiscalYearStart, readTrialBalance, reportMoneyToCents } from './qbo-report';
import { QboSandbox } from '@/test/qbo-sandbox';

const FIX = path.join(__dirname, '__fixtures__', 'qbo');
const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(FIX, name), 'utf8'));

interface Call {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
  readonly headers: Headers;
}

/** Replays fixtures: each route answers with a fixture and a status. */
function replay(
  routes: readonly {
    readonly match: (call: Call) => boolean;
    readonly status?: number;
    readonly file?: string;
    readonly throws?: boolean;
    readonly headers?: Record<string, string>;
  }[],
) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const raw = init?.body ? String(init.body) : null;
    const call: Call = {
      method: init?.method ?? 'GET',
      url,
      body: raw && raw.startsWith('{') ? JSON.parse(raw) : raw,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const route = routes.find((r) => r.match(call));
    if (!route) throw new Error(`no fixture for ${call.method} ${url.pathname}${url.search}`);
    if (route.throws) throw new DOMException('The operation timed out.', 'TimeoutError');
    return new Response(route.file ? readFileSync(path.join(FIX, route.file), 'utf8') : '{}', {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json', ...route.headers },
    });
  };
  const provider = new QboProvider({
    clientId: 'abc',
    clientSecret: 'shh',
    redirectUri: 'https://ledger.example/api/v1/oauth/qbo/callback',
    environment: 'sandbox',
    fetch: fetchImpl,
    sleep: async () => undefined,
    limits: false,
  });
  return { provider, calls };
}

const conn: Connection = {
  realmId: '9130350000000001',
  tokens: {
    accessToken: 'tok',
    refreshToken: 'ref',
    accessExpiresAt: '2099-01-01T00:00:00Z',
    refreshExpiresAt: '2099-01-01T00:00:00Z',
  },
};
const is = (method: string, pathPart: string, extra?: (url: URL) => boolean) => (call: Call) =>
  call.method === method && call.url.pathname.includes(pathPart) && (!extra || extra(call.url));

const ids: QboRefs = {
  account: (id) => id,
  customer: () => '58',
  vendor: () => '60',
  term: () => '3',
  saleItem: (line) => ({ 'L-4100': '21', 'L-4000': '22', 'L-4400': '23' })[line.accountId] ?? '1',
  taxItem: () => '24',
  badDebtItem: () => '25',
  link: (ref) => ({ id: `R-${ref.localId}`, type: 'Invoice' }),
  undepositedAccount: '4',
  defaultBankAccount: '35',
  taxMode: 'item_liability',
  clearingItem: null,
  clearingAccount: null,
};

const B = (n: number) => BigInt(n);
const inv1042: SyncDoc = {
  kind: 'sale',
  localType: 'invoice',
  localId: 'inv-1042',
  date: '2026-10-31',
  label: 'INV-1042',
  number: 'INV-1042',
  memo: null,
  voided: false,
  customerId: 'harbor',
  dueDate: '2026-11-30',
  termsId: 'net30',
  poNumber: 'PO-77',
  lines: [
    {
      itemId: null,
      accountId: 'L-4100',
      description: 'Storage, pallet months',
      quantity: '412',
      unitPrice: '18.5000',
      amountCents: B(762200),
      serviceDate: null,
    },
    {
      itemId: null,
      accountId: 'L-4000',
      description: 'Kit assembly',
      quantity: '3000',
      unitPrice: '2.7500',
      amountCents: B(825000),
      serviceDate: null,
    },
    {
      itemId: null,
      accountId: 'L-4400',
      description: 'Labels',
      quantity: '3000',
      unitPrice: '0.0350',
      amountCents: B(10500),
      serviceDate: null,
    },
  ],
  taxLines: [{ taxRateId: 'rate', rateName: 'Port County 8.25%', accountId: 'L-2200', amountCents: B(866) }],
  totalCents: B(1598566),
};

describe('OAuth (8.2)', () => {
  it('builds the Intuit sign in address with the accounting scope, redirect and state', () => {
    const url = new URL(replay([]).provider.authorizeUrl('state-123'));
    expect(url.origin + url.pathname).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'abc',
      response_type: 'code',
      scope: 'com.intuit.quickbooks.accounting',
      redirect_uri: 'https://ledger.example/api/v1/oauth/qbo/callback',
      state: 'state-123',
    });
  });

  it('trades the code with basic auth and reads both expiry times', async () => {
    const { provider, calls } = replay([{ match: is('POST', '/tokens/bearer'), file: 'token.json' }]);
    const before = Date.now();
    const tokens = await provider.exchangeCode('code-1');
    expect(tokens.refreshToken).toBe('AB11780000fixturerefresh');
    expect(Date.parse(tokens.accessExpiresAt) - before).toBeGreaterThanOrEqual(3_599_000);
    expect(Date.parse(tokens.refreshExpiresAt) - before).toBeGreaterThanOrEqual(8_726_399_000);
    expect(calls[0]!.headers.get('authorization')).toBe(`Basic ${Buffer.from('abc:shh').toString('base64')}`);
    expect(String(calls[0]!.body)).toContain('grant_type=authorization_code');
  });

  it('turns a refused refresh into an auth error in plain words', async () => {
    const { provider } = replay([
      { match: is('POST', '/tokens/bearer'), status: 400, file: 'token-invalid-grant.json' },
    ]);
    await expect(provider.refresh(conn)).rejects.toMatchObject({
      kind: 'auth',
      message: 'QuickBooks no longer accepts this sign in. Connect QuickBooks again.',
    });
  });
});

describe('reading the company', () => {
  it('reads the company name and every account, active or not', async () => {
    const { provider, calls } = replay([
      { match: is('GET', '/companyinfo/'), file: 'companyinfo.json' },
      { match: is('GET', '/query'), file: 'query-accounts.json' },
    ]);
    expect(await provider.companyName(conn)).toBe('Sandbox Company_US_1');
    const accounts = await provider.listAccounts(conn);
    expect(accounts).toHaveLength(5);
    expect(accounts.find((row) => row.id === '35')).toEqual({
      id: '35',
      name: 'Checking',
      number: '1000',
      type: 'Bank',
      subtype: 'Checking',
      active: true,
    });
    expect(accounts.find((row) => row.id === '40')?.active).toBe(false);
    const query = calls[1]!.url.searchParams.get('query');
    expect(query).toBe('select * from Account where Active IN (true, false) startposition 1 maxresults 1000');
    expect(calls[1]!.url.searchParams.get('minorversion')).toBe('75');
    expect(calls[1]!.headers.get('authorization')).toBe('Bearer tok');
  });
});

describe('sending (8.3, 8.5)', () => {
  it('creates with a request id and reads back the id, SyncToken and the owned hash', async () => {
    const { provider, calls } = replay([{ match: is('POST', '/invoice'), file: 'invoice-create.json' }]);
    const ref = await provider.push(conn, {
      doc: inv1042,
      ids,
      existing: null,
      requestId: (part) => `rid-${part}`,
    });
    expect(ref).toMatchObject({ remoteType: 'Invoice', remoteId: '130', syncToken: '0', extra: {} });
    expect(calls[0]!.url.searchParams.get('requestid')).toBe('rid-main');
    expect(calls[0]!.body).not.toHaveProperty('Id');
    // What QuickBooks answered holds the same owned fields as what Ledger sent.
    const answered = (fixture('invoice-create.json') as { Invoice: Record<string, unknown> }).Invoice;
    expect(ref.ownedHash).toBe(provider.ownedHashOf('Invoice', answered));
    expect(ref.ownedHash).toBe(
      ownedHash('Invoice', qboWrites(inv1042, { ...ids, customer: () => '58', term: () => '3' }).main.body),
    );
  });

  it('updates a record that has a remote id: Id and SyncToken, never a second create', async () => {
    const { provider, calls } = replay([{ match: is('POST', '/invoice'), file: 'invoice-create.json' }]);
    await provider.push(conn, {
      doc: inv1042,
      ids,
      existing: { remoteType: 'Invoice', remoteId: '130', syncToken: '0', extra: {}, ownedHash: 'x' },
      requestId: () => 'rid-2',
    });
    expect(calls[0]!.body).toMatchObject({ Id: '130', SyncToken: '0', sparse: false, DocNumber: 'INV-1042' });
  });

  it('reads a stale SyncToken, a closed period and a lost sign in', async () => {
    const stale = replay([{ match: is('POST', '/invoice'), status: 400, file: 'fault-stale.json' }]);
    await expect(
      stale.provider.push(conn, {
        doc: inv1042,
        ids,
        existing: { remoteType: 'Invoice', remoteId: '130', syncToken: '0', extra: {}, ownedHash: 'x' },
        requestId: () => 'r',
      }),
    ).rejects.toMatchObject({ kind: 'stale', remoteCode: '5010' });
    const closed = replay([{ match: is('POST', '/invoice'), status: 400, file: 'fault-closed-period.json' }]);
    await expect(
      closed.provider.push(conn, { doc: inv1042, ids, existing: null, requestId: () => 'r' }),
    ).rejects.toMatchObject({
      kind: 'refused',
      message:
        'QuickBooks says the October 2026 books are closed there. Ask your accountant to open it, or change the date in Ledger to an open month.',
    });
    const auth = replay([{ match: is('POST', '/invoice'), status: 401, file: 'fault-auth.json' }]);
    await expect(
      auth.provider.push(conn, { doc: inv1042, ids, existing: null, requestId: () => 'r' }),
    ).rejects.toMatchObject({ kind: 'auth' });
  });

  it('backs off on 429 with Retry-After and calls a timeout a network error to retry', async () => {
    const slow = replay([{ match: is('POST', '/invoice'), status: 429, headers: { 'retry-after': '42' } }]);
    await expect(
      slow.provider.push(conn, { doc: inv1042, ids, existing: null, requestId: () => 'r' }),
    ).rejects.toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 42 });
    const timeout = replay([{ match: is('POST', '/invoice'), throws: true }]);
    const error = await timeout.provider
      .push(conn, { doc: inv1042, ids, existing: null, requestId: () => 'r' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SyncError);
    expect((error as SyncError).kind).toBe('network');
  });

  it('voids what QuickBooks can void and deletes the rest', async () => {
    const { provider, calls } = replay([
      {
        match: is('POST', '/invoice', (url) => url.searchParams.get('operation') === 'void'),
        file: 'invoice-void.json',
      },
      {
        match: is('POST', '/bill', (url) => url.searchParams.get('operation') === 'delete'),
        file: 'bill-delete.json',
      },
    ]);
    const voided = await provider.voidDoc(
      conn,
      'invoice',
      { remoteType: 'Invoice', remoteId: '130', syncToken: '1', extra: {}, ownedHash: 'x' },
      (part) => `v-${part}`,
    );
    expect(voided.syncToken).toBe('2');
    await provider.voidDoc(
      conn,
      'bill',
      { remoteType: 'Bill', remoteId: '145', syncToken: '0', extra: {}, ownedHash: 'x' },
      (part) => `d-${part}`,
    );
    expect(
      calls.map((call) => `${call.url.pathname.split('/').pop()}?${call.url.searchParams.get('operation')}`),
    ).toEqual(['invoice?void', 'bill?delete']);
    expect(calls[0]!.body).toEqual({ Id: '130', SyncToken: '1' });
  });

  it('voids or deletes every kind of record it sends, under the same Id, with a follow up record first', async () => {
    const sandbox = new QboSandbox();
    const live: Connection = {
      realmId: sandbox.realmId,
      tokens: { ...conn.tokens, accessToken: sandbox.accessToken },
    };
    const provider = sandbox.provider();
    // Payment and BillPayment are voided (QuickBooks keeps them at zero); the rest are deleted.
    const expected: Record<QboEntity, 'void' | 'delete'> = {
      Invoice: 'void',
      Payment: 'void',
      BillPayment: 'void',
      CreditMemo: 'delete',
      Deposit: 'delete',
      Bill: 'delete',
      VendorCredit: 'delete',
      Purchase: 'delete',
      Transfer: 'delete',
      JournalEntry: 'delete',
    };
    for (const [entity, operation] of Object.entries(expected) as [QboEntity, 'void' | 'delete'][]) {
      const row = sandbox.makeInQuickBooks(entity, { TxnDate: '2026-10-05', Line: [] });
      const follow =
        entity === 'CreditMemo'
          ? sandbox.makeInQuickBooks('Payment', { TxnDate: '2026-10-05', TotalAmt: 0 })
          : null;
      const before = sandbox.requests.length;
      const done = await provider.voidDoc(
        live,
        'manual',
        {
          remoteType: entity,
          remoteId: row.Id,
          syncToken: row.SyncToken,
          extra: follow
            ? { apply: { remoteType: 'Payment', remoteId: follow.Id, syncToken: follow.SyncToken } }
            : {},
          ownedHash: 'x',
        },
        (part) => `void-${entity}-${part}`,
      );
      expect(done.remoteId, entity).toBe(row.Id);
      expect(done.ownedHash).toBe('void');
      expect(done.extra).toEqual({});
      const after = sandbox.rows(entity).find((found) => found.Id === row.Id)!;
      expect(operation === 'void' ? after.Voided : after.status, entity).toBe(
        operation === 'void' ? true : 'Deleted',
      );
      expect(after.SyncToken, entity).toBe('1');
      const paths = sandbox.requests.slice(before).map((request) => request.path);
      expect(paths.at(-1), entity).toBe(`${entity.toLowerCase()}?${operation}`);
      if (follow) {
        expect(paths[0]).toBe('payment?delete');
        expect(sandbox.rows('Payment').find((found) => found.Id === follow.Id)!.status).toBe('Deleted');
      }
    }
    // Already gone there: voiding again is quiet, not an error.
    const gone = sandbox.makeInQuickBooks('Bill', { TxnDate: '2026-10-05', Line: [] });
    sandbox.deleteInQuickBooks('Bill', gone.Id);
    await expect(
      provider.voidDoc(
        live,
        'bill',
        { remoteType: 'Bill', remoteId: gone.Id, syncToken: '1', extra: {}, ownedHash: 'x' },
        () => 'again',
      ),
    ).resolves.toMatchObject({ remoteId: gone.Id });
  });
});

describe('changes made in QuickBooks (8.5)', () => {
  it('reads change data capture: updates, records made there and deletions', async () => {
    const { provider, calls } = replay([{ match: is('GET', '/cdc'), file: 'cdc.json' }]);
    const changes = await provider.fetchChanges(conn, '2026-12-01T08:00:00Z', ['Invoice', 'Bill']);
    expect(changes.map((change) => [change.remoteType, change.remoteId, change.operation])).toEqual([
      ['Invoice', '130', 'Update'],
      ['Invoice', '151', 'Create'],
      ['Bill', '145', 'Delete'],
    ]);
    expect(changes[2]!.entity).toBeNull();
    expect(calls[0]!.url.searchParams.get('entities')).toBe('Invoice,Bill');
    expect(calls[0]!.url.searchParams.get('changedSince')).toBe('2026-12-01T08:00:00Z');
  });

  it('asks with ISO 8601 even when the cursor is Postgres text, and refuses a cursor that is not a time', async () => {
    const { provider, calls } = replay([{ match: is('GET', '/cdc'), file: 'cdc.json' }]);
    await provider.fetchChanges(conn, '2026-12-02 10:21:47.461-06', ['Invoice']);
    expect(calls[0]!.url.searchParams.get('changedSince')).toBe('2026-12-02T16:21:47Z');
    await expect(provider.fetchChanges(conn, 'not a time', ['Invoice'])).rejects.toMatchObject({
      kind: 'setup',
    });
    expect(calls).toHaveLength(1);
  });

  it('the company in memory refuses Postgres text and a time older than 30 days, as QuickBooks does', async () => {
    const sandbox = new QboSandbox();
    const ask = async (since: string) => {
      const url = `https://sandbox.test/v3/company/${sandbox.realmId}/cdc?entities=Invoice&changedSince=${encodeURIComponent(since)}`;
      return (
        await sandbox.fetch(url, { headers: { Authorization: `Bearer ${sandbox.accessToken}` } })
      ).json() as Promise<{ Fault?: { Error: { Detail: string }[] }; CDCResponse?: unknown }>;
    };
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
    expect((await ask('2026-12-02 10:21:47.461-06')).Fault!.Error[0]!.Detail).toBe(
      'Property Name:cdc with changedSince date 2026-12-02 10:21:47.461-06 which is older than fixed days specified is unsupported or invalid',
    );
    expect((await ask(old)).Fault!.Error[0]!.Detail).toMatch(
      /which is older than fixed days specified is unsupported or invalid$/,
    );
    expect((await ask(sandbox.now())).CDCResponse).toBeDefined();
  });

  it('reads both webhook shapes', () => {
    expect(parseWebhook(fixture('webhook-legacy.json'))).toEqual([
      {
        realmId: '9130350000000001',
        name: 'Invoice',
        id: '130',
        operation: 'Update',
        lastUpdated: '2026-12-01T17:10:00.000Z',
      },
      {
        realmId: '9130350000000001',
        name: 'Bill',
        id: '145',
        operation: 'Delete',
        lastUpdated: '2026-12-01T17:30:00.000Z',
      },
      {
        realmId: '9130350000000001',
        name: 'Customer',
        id: '58',
        operation: 'Merge',
        lastUpdated: '2026-12-01T17:31:00.000Z',
      },
    ]);
    expect(parseWebhook(fixture('webhook-cloudevents.json'))).toEqual([
      {
        realmId: '9130350000000001',
        name: 'Invoice',
        id: '151',
        operation: 'Create',
        lastUpdated: '2026-12-01T17:20:00.000Z',
      },
    ]);
    expect(parseWebhook({ nonsense: true })).toEqual([]);
  });
});

describe('the trial balance for a month (8.6)', () => {
  it('is the balance at the month end less the balance the day before the month, per account', async () => {
    const { provider, calls } = replay([
      { match: is('GET', '/query'), file: 'query-accounts.json' },
      {
        match: is('GET', '/reports/TrialBalance', (url) => url.searchParams.get('end_date') === '2026-11-30'),
        file: 'trial-balance-2026-11-30.json',
      },
      {
        match: is('GET', '/reports/TrialBalance', (url) => url.searchParams.get('end_date') === '2026-10-31'),
        file: 'trial-balance-2026-10-31.json',
      },
    ]);
    const tb = await provider.trialBalance(conn, '2026-11-01', '2026-11-30', { fiscalYearStartMonth: 1 });
    const net = Object.fromEntries(tb.accounts.map((row) => [row.name, row.netCents]));
    expect(net).toEqual({
      Checking: B(0),
      'Accounts Receivable (A/R)': B(1598566),
      Services: B(-1597700),
      'Sales Tax Payable': B(-866),
    });
    // QuickBooks reads the period from both dates; with end_date alone it reports this fiscal year to date.
    const reports = calls
      .filter((call) => call.url.pathname.endsWith('/reports/TrialBalance'))
      .map((call) => [
        call.url.searchParams.get('start_date'),
        call.url.searchParams.get('end_date'),
        call.url.searchParams.get('accounting_method'),
      ]);
    expect(reports).toEqual([
      ['2026-01-01', '2026-11-30', 'Accrual'],
      ['2026-01-01', '2026-10-31', 'Accrual'],
    ]);
  });

  it('reads the documented report shape: nested sections, Debit and Credit by title, exact cents', () => {
    const balances = readTrialBalance(fixture('trial-balance-sections.json'));
    expect(Object.fromEntries([...balances].map(([id, row]) => [id, [row.name, row.cents]]))).toEqual({
      '35': ['Checking', B(162350)],
      '36': ['Savings:Reserve', B(2500)],
      '84': ['Accounts Receivable (A/R)', B(284900)],
      '33': ['Accounts Payable (A/P)', B(-26000)],
      '1150040005': ['Customer credits', B(-55000)],
      '1150040006': ['Kitting and assembly', B(-297700)],
      '1150040009': ['Bank and card fees', B(150)],
    });
    // Columns are found by title, not place; a report with one money column reads it as the net.
    const swapped = {
      Columns: { Column: [{ ColTitle: '' }, { ColTitle: 'Credit' }, { ColTitle: 'Debit' }] },
      Rows: { Row: [{ ColData: [{ value: 'A', id: '1' }, { value: '5.00' }, { value: '' }] }] },
    };
    expect(readTrialBalance(swapped).get('1')!.cents).toBe(B(-500));
    const net = {
      Columns: {
        Column: [
          { ColTitle: '', ColType: 'Account' },
          { ColTitle: 'Amount', ColType: 'Money' },
        ],
      },
      Rows: { Row: [{ ColData: [{ value: 'A', id: '1' }, { value: '-7.25' }] }] },
    };
    expect(readTrialBalance(net).get('1')!.cents).toBe(B(-725));
    expect(readTrialBalance({}).size).toBe(0);
  });

  it('reads amounts as exact cents', () => {
    const inputs: unknown[] = [
      '1201.5',
      '1,201.50',
      '$1,201.50',
      '-12',
      '(12.00)',
      '',
      null,
      'n/a',
      0.07,
      '4.005',
      '0.125',
      '-0.125',
    ];
    expect(inputs.map(reportMoneyToCents)).toEqual([
      B(120150),
      B(120150),
      B(120150),
      B(-1200),
      B(-1200),
      B(0),
      B(0),
      B(0),
      B(7),
      B(401),
      B(13),
      B(-13),
    ]);
    expect(reportMoneyToCents('90071992547409.93')).toBe(BigInt('9007199254740993'));
  });

  it('starts each report at the fiscal year holding its end date', () => {
    expect(fiscalYearStart('2019-06-30', 1)).toBe('2019-01-01');
    expect(fiscalYearStart('2019-05-31', 7)).toBe('2018-07-01');
    expect(fiscalYearStart('2019-07-31', 7)).toBe('2019-07-01');
    expect(fiscalYearStart('2019-07-31', 0)).toBe('2019-01-01');
  });

  it('gets a past year month right against the test company, which like QuickBooks ignores end_date alone', async () => {
    const sandbox = new QboSandbox();
    const live: Connection = {
      realmId: sandbox.realmId,
      tokens: { ...conn.tokens, accessToken: sandbox.accessToken },
    };
    const checking = sandbox.seedAccount('Checking', 'Bank', 'Checking', '1000');
    const kitting = sandbox.seedAccount('Kitting', 'Income', 'ServiceFeeIncome', '4000');
    const entry = (date: string, amount: number) =>
      sandbox.makeInQuickBooks('JournalEntry', {
        TxnDate: date,
        Line: [
          {
            DetailType: 'JournalEntryLineDetail',
            Amount: amount,
            JournalEntryLineDetail: { PostingType: 'Debit', AccountRef: { value: checking } },
          },
          {
            DetailType: 'JournalEntryLineDetail',
            Amount: amount,
            JournalEntryLineDetail: { PostingType: 'Credit', AccountRef: { value: kitting } },
          },
        ],
      });
    entry('2019-05-10', 50);
    entry('2019-06-10', 2977);
    entry('2019-07-02', 7);
    entry(sandbox.now().slice(0, 10), 1000);
    const tb = await sandbox
      .provider()
      .trialBalance(live, '2019-06-01', '2019-06-30', { fiscalYearStartMonth: 1 });
    expect(Object.fromEntries(tb.accounts.map((row) => [row.id, row.netCents]))).toEqual({
      [checking]: B(297700),
      [kitting]: B(-297700),
    });
    // Asked with end_date alone it answers for this fiscal year to date: what the first live run read for 2019.
    const alone = `https://sandbox.test/v3/company/${sandbox.realmId}/reports/TrialBalance?end_date=2019-06-30`;
    const answer = (await (
      await sandbox.fetch(alone, { headers: { Authorization: `Bearer ${sandbox.accessToken}` } })
    ).json()) as { Header: { EndPeriod: string } };
    expect(answer.Header.EndPeriod).toBe(sandbox.now().slice(0, 10));
  });
});

describe('updates carry what QuickBooks requires', () => {
  it('reads fault 2020 in plain words', async () => {
    const { provider } = replay([
      { match: is('POST', '/invoice'), status: 400, file: 'fault-required-param.json' },
    ]);
    await expect(
      provider.push(conn, {
        doc: inv1042,
        ids,
        existing: { remoteType: 'Invoice', remoteId: '130', syncToken: '0', extra: {}, ownedHash: 'x' },
        requestId: () => 'r',
      }),
    ).rejects.toMatchObject({
      kind: 'refused',
      remoteCode: '2020',
      message:
        'QuickBooks says a field it needs is missing (DepositToAccountRef). Send it again, and if QuickBooks refuses it again, tell KitStak.',
    });
  });

  it("refuses a Deposit update without DepositToAccountRef even sparse; Ledger's full update and a sparse edit carrying it go through", async () => {
    const sandbox = new QboSandbox();
    const live: Connection = {
      realmId: sandbox.realmId,
      tokens: { ...conn.tokens, accessToken: sandbox.accessToken },
    };
    const provider = sandbox.provider();
    const checking = sandbox.seedAccount('Checking', 'Bank', 'Checking', '1000');
    const fees = sandbox.seedAccount('Fees', 'Expense', 'BankCharges', '6800');
    const payment = sandbox.makeInQuickBooks('Payment', {
      TxnDate: '2019-06-05',
      TotalAmt: 300,
      CustomerRef: { value: '1' },
      Line: [],
    });
    const doc = {
      kind: 'deposit',
      localType: 'deposit',
      localId: 'dep-1',
      date: '2019-06-06',
      label: 'Deposit',
      memo: null,
      voided: false,
      bankAccountId: 'L-1000',
      payments: [{ target: { localType: 'payment', localId: 'pay-1' }, amountCents: B(30000) }],
      fees: [{ accountId: 'L-6800', amountCents: B(150) }],
    } as unknown as SyncDoc;
    const depositIds: QboRefs = {
      ...ids,
      account: (id) => (id === 'L-1000' ? checking : fees),
      link: () => ({ id: payment.Id, type: 'Payment' }),
    };
    const made = await provider.push(live, {
      doc,
      ids: depositIds,
      existing: null,
      requestId: (part) => `dep-${part}`,
    });
    const send = (body: Record<string, unknown>) =>
      sandbox.fetch(`https://sandbox.test/v3/company/${sandbox.realmId}/deposit?minorversion=75`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sandbox.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    // Someone moves the date through the API with only the date: QuickBooks refuses it.
    const refused = await send({
      Id: made.remoteId,
      SyncToken: made.syncToken,
      sparse: true,
      TxnDate: '2019-06-27',
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      Fault: { Error: [{ code: '2020', element: 'DepositToAccountRef' }] },
    });
    // With the required fields copied from the record it goes through.
    const held = sandbox.rows('Deposit').find((row) => row.Id === made.remoteId)!;
    const moved = await send({
      ...updateCarry('Deposit', held),
      Id: made.remoteId,
      SyncToken: held.SyncToken,
      sparse: true,
      TxnDate: '2019-06-27',
    });
    expect(moved.status).toBe(200);
    // Ledger's own update keeps the Id, raises the SyncToken and carries the account.
    const before = sandbox.requests.length;
    const again = await provider.push(live, {
      doc,
      ids: depositIds,
      existing: { ...made, syncToken: '1' },
      requestId: (part) => `dep2-${part}`,
    });
    expect(again).toMatchObject({ remoteId: made.remoteId, syncToken: '2' });
    expect(sandbox.requests.length - before).toBe(1);
    expect(sandbox.rows('Deposit').find((row) => row.Id === made.remoteId)).toMatchObject({
      DepositToAccountRef: { value: checking },
      TxnDate: '2019-06-06',
    });
  });

  it('a full update missing a required field is refused by the test company, as QuickBooks does', async () => {
    const sandbox = new QboSandbox();
    const row = sandbox.makeInQuickBooks('Transfer', {
      TxnDate: '2019-06-16',
      FromAccountRef: { value: '1' },
      ToAccountRef: { value: '2' },
      Amount: 25,
    });
    const answer = await sandbox.fetch(`https://sandbox.test/v3/company/${sandbox.realmId}/transfer`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sandbox.accessToken}` },
      body: JSON.stringify({
        Id: row.Id,
        SyncToken: row.SyncToken,
        sparse: false,
        TxnDate: '2019-06-27',
        Amount: 25,
      }),
    });
    expect(await answer.json()).toMatchObject({
      Fault: { Error: [{ code: '2020', element: 'FromAccountRef' }] },
    });
  });
});

describe('rate limits (Intuit per company limits)', () => {
  it('holds at most 10 calls at once per company and 500 a minute', async () => {
    expect(QBO_MAX_AT_ONCE).toBe(10);
    expect(QBO_MAX_PER_MINUTE).toBe(500);
    const releases = [];
    for (let i = 0; i < QBO_MAX_AT_ONCE; i += 1)
      releases.push(await takeQboSlot('realm-window', async () => undefined));
    let eleventh = false;
    const waiting = takeQboSlot(
      'realm-window',
      async () => new Promise((resolve) => setTimeout(resolve, 5)),
    ).then((release) => {
      eleventh = true;
      return release;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(eleventh).toBe(false);
    releases[0]!();
    (await waiting)();
    expect(eleventh).toBe(true);
    for (const release of releases.slice(1)) release();
  });
});

describe('setup records QuickBooks already has the number or name of', () => {
  it('reads a taken account number as a duplicate, in plain words', async () => {
    const { provider } = replay([
      { match: is('POST', '/account'), status: 400, file: 'fault-duplicate-number.json' },
    ]);
    await expect(
      provider.createAccount(
        conn,
        { name: 'Checking', number: '1000', type: 'Bank', subtype: 'Checking' },
        'r',
      ),
    ).rejects.toMatchObject({
      kind: 'duplicate',
      remoteCode: '6000',
      message:
        "QuickBooks already has an account with this number. Match Ledger's account to it in Settings, Accounting, or change the number in QuickBooks.",
    });
  });

  it('the company in memory refuses a taken AcctNum and a taken name the way QuickBooks does', async () => {
    const sandbox = new QboSandbox();
    const live: Connection = {
      realmId: sandbox.realmId,
      tokens: { ...conn.tokens, accessToken: sandbox.accessToken },
    };
    const provider = sandbox.provider();
    sandbox.seedAccount('Checking 4d6e4a', 'Bank', 'Checking', '1000');
    await expect(
      provider.createAccount(
        live,
        { name: 'Checking bf985d', number: '1000', type: 'Bank', subtype: 'Checking' },
        'a1',
      ),
    ).rejects.toMatchObject({ kind: 'duplicate', remoteCode: '6000' });
    await expect(
      provider.createAccount(
        live,
        { name: 'checking 4d6e4a', number: '1001', type: 'Bank', subtype: 'Checking' },
        'a2',
      ),
    ).rejects.toMatchObject({ kind: 'duplicate', remoteCode: '6240' });
    // No number at all never clashes on the number.
    expect(
      await provider.createAccount(
        live,
        { name: 'Sales tax clearing', number: '', type: 'Income', subtype: 'ServiceFeeIncome' },
        'a3',
      ),
    ).toBeTruthy();
    expect(sandbox.rows('Account').filter((row) => row.AcctNum === '1000')).toHaveLength(1);
  });

  it('never reuses an item of the same name that points at another account', async () => {
    const sandbox = new QboSandbox();
    const live: Connection = {
      realmId: sandbox.realmId,
      tokens: { ...conn.tokens, accessToken: sandbox.accessToken },
    };
    const provider = sandbox.provider();
    const mine = sandbox.seedAccount('Bad debt', 'Expense', 'BadDebts', '6900');
    const other = sandbox.seedAccount('Bad debt old', 'Expense', 'BadDebts', '6901');
    const item = sandbox.makeInQuickBooks('Item', {
      Name: 'Bad debt 6900',
      Type: 'Service',
      IncomeAccountRef: { value: mine },
      Active: true,
    });
    expect(await provider.ensureItem(live, { name: 'Bad debt 6900', accountId: mine }, 'i1')).toBe(item.Id);
    await expect(
      provider.ensureItem(live, { name: 'Bad debt 6900', accountId: other }, 'i2'),
    ).rejects.toMatchObject({
      kind: 'duplicate',
      message:
        'QuickBooks already has an item named Bad debt 6900 on another income account. Rename that item in QuickBooks, or point it at the account Ledger uses, then send it again.',
    });
  });
});
