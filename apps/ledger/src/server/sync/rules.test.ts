/**
 * SPEC 8.2, 8.5, 8.6 pure rules: request ids, the owned hash, the retry and parking schedule, the
 * webhook signature, sealed tokens, the wizard's suggestions, the totals check and QuickBooks faults
 * in plain words.
 */
import { describe, expect, it } from 'vitest';
import { open, parseKey, seal, SealError } from './crypto';
import { duplicateFault, plainQboFault } from './errors';
import {
  accountClash,
  partyClash,
  suggestAccount,
  suggestParty,
  vendorDisplayName,
  remoteAccountKind,
} from './matching';
import {
  afterFailure,
  changeWindow,
  compareParity,
  hashOf,
  isoSeconds,
  parseInstant,
  PARK_AFTER_FAILURES,
  requestIdFor,
  stableJson,
  verifyWebhook,
  webhookSignature,
} from './rules';
import type { RemoteAccount } from './types';

const B = (n: number) => BigInt(n);

describe('request ids (8.5 idempotency)', () => {
  it('are the same for the same org, record and version, so a retry asks for the same thing', () => {
    const a = requestIdFor('org-1', 'invoice', 'inv-1', 1, 'main');
    expect(a).toBe(requestIdFor('org-1', 'invoice', 'inv-1', 1, 'main'));
    expect(a).toHaveLength(50);
    expect(a).toMatch(/^[0-9a-f]{50}$/);
  });
  it('change with the version, the part, the record and the org', () => {
    const a = requestIdFor('org-1', 'invoice', 'inv-1', 1, 'main');
    expect(requestIdFor('org-1', 'invoice', 'inv-1', 2, 'main')).not.toBe(a);
    expect(requestIdFor('org-1', 'invoice', 'inv-1', 1, 'tax')).not.toBe(a);
    expect(requestIdFor('org-1', 'invoice', 'inv-2', 1, 'main')).not.toBe(a);
    expect(requestIdFor('org-2', 'invoice', 'inv-1', 1, 'main')).not.toBe(a);
  });
});

describe('the owned hash', () => {
  it('does not depend on key order and keeps bigints exact', () => {
    expect(stableJson({ b: B(1598566), a: [1, { y: 2, x: 1 }] })).toBe(
      '{"a":[1,{"x":1,"y":2}],"b":"1598566"}',
    );
    expect(hashOf({ a: 1, b: 2 })).toBe(hashOf({ b: 2, a: 1 }));
    expect(hashOf({ a: B(1) })).not.toBe(hashOf({ a: B(2) }));
  });
});

describe('failures: 1, 5, 15 and 60 minutes, then every 6 hours; the 8th parks', () => {
  it('follows the schedule', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => afterFailure(n))).toEqual([
      { park: false, delayMinutes: 1 },
      { park: false, delayMinutes: 5 },
      { park: false, delayMinutes: 15 },
      { park: false, delayMinutes: 60 },
      { park: false, delayMinutes: 360 },
      { park: false, delayMinutes: 360 },
      { park: false, delayMinutes: 360 },
    ]);
    expect(PARK_AFTER_FAILURES).toBe(8);
    expect(afterFailure(8)).toEqual({ park: true });
    expect(afterFailure(9)).toEqual({ park: true });
  });
});

describe('webhook signature (QBO_WEBHOOK_VERIFIER)', () => {
  const body = '{"eventNotifications":[]}';
  it("matches Intuit's base64 HMAC SHA-256 of the raw body", () => {
    expect(webhookSignature(body, 'qbo-verifier-token-test')).toBe(
      'fuDZUXIcrGYTqrNbThQCUcXddoygYt7/19iSn7wVSOU=',
    );
    expect(
      verifyWebhook(body, 'fuDZUXIcrGYTqrNbThQCUcXddoygYt7/19iSn7wVSOU=', 'qbo-verifier-token-test'),
    ).toBe(true);
  });
  it('refuses a changed body, a wrong token, a missing signature and a missing verifier', () => {
    const signature = webhookSignature(body, 'qbo-verifier-token-test');
    expect(verifyWebhook(`${body} `, signature, 'qbo-verifier-token-test')).toBe(false);
    expect(verifyWebhook(body, signature, 'another-token')).toBe(false);
    expect(verifyWebhook(body, null, 'qbo-verifier-token-test')).toBe(false);
    expect(verifyWebhook(body, signature, undefined)).toBe(false);
    expect(verifyWebhook(body, 'short', 'qbo-verifier-token-test')).toBe(false);
  });
});

describe('sealed tokens (AES-256-GCM)', () => {
  const key = parseKey('a'.repeat(64));
  it('opens what it sealed, with a fresh nonce each time', () => {
    const one = seal('refresh-token-123', key);
    expect(one).not.toContain('refresh-token-123');
    expect(open(one, key)).toBe('refresh-token-123');
    expect(seal('refresh-token-123', key)).not.toBe(one);
  });
  it('refuses a changed byte or another key', () => {
    const sealed = seal('secret', key);
    const parts = sealed.split('.');
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 1;
    expect(() => open([parts[0], parts[1], parts[2], body.toString('base64url')].join('.'), key)).toThrow(
      SealError,
    );
    expect(() => open(sealed, parseKey(Buffer.alloc(32, 9).toString('base64')))).toThrow(SealError);
  });
  it('reads the key as hex or base64 and refuses anything not 32 bytes', () => {
    expect(parseKey(Buffer.alloc(32, 1).toString('base64'))).toHaveLength(32);
    expect(() => parseKey('')).toThrow(/not set/);
    expect(() => parseKey('abcd')).toThrow(/32 bytes/);
  });
});

const remote: RemoteAccount[] = [
  {
    id: '1',
    name: 'Accounts Receivable (A/R)',
    number: null,
    type: 'Accounts Receivable',
    subtype: 'AccountsReceivable',
    active: true,
  },
  {
    id: '2',
    name: 'Accounts Payable (A/P)',
    number: null,
    type: 'Accounts Payable',
    subtype: 'AccountsPayable',
    active: true,
  },
  {
    id: '3',
    name: 'Undeposited Funds',
    number: null,
    type: 'Other Current Asset',
    subtype: 'UndepositedFunds',
    active: true,
  },
  {
    id: '4',
    name: 'Storage Revenue',
    number: '4100',
    type: 'Income',
    subtype: 'ServiceFeeIncome',
    active: true,
  },
  { id: '5', name: 'Kit assembly', number: null, type: 'Income', subtype: 'ServiceFeeIncome', active: true },
  {
    id: '6',
    name: 'Old rent',
    number: '6200',
    type: 'Expense',
    subtype: 'RentOrLeaseOfBuildings',
    active: false,
  },
];

describe('the mapping wizard suggestions (8.2)', () => {
  it('matches accounts by number, then name, then the kind QuickBooks keeps itself', () => {
    expect(
      suggestAccount(
        { id: 'a', number: '4100', name: 'Storage', type: 'revenue', subtype: 'revenue', systemKey: null },
        remote,
      ),
    ).toEqual({ kind: 'match', remoteId: '4', by: 'number' });
    expect(
      suggestAccount(
        {
          id: 'b',
          number: '4000',
          name: 'Kit Assembly',
          type: 'revenue',
          subtype: 'revenue',
          systemKey: null,
        },
        remote,
      ),
    ).toEqual({ kind: 'match', remoteId: '5', by: 'name' });
    expect(
      suggestAccount(
        {
          id: 'c',
          number: '1100',
          name: 'Money owed to you',
          type: 'asset',
          subtype: 'receivable',
          systemKey: 'ar',
        },
        remote,
      ),
    ).toEqual({ kind: 'match', remoteId: '1', by: 'role' });
    expect(
      suggestAccount(
        {
          id: 'd',
          number: '2150',
          name: 'Customer credits',
          type: 'liability',
          subtype: 'other_current',
          systemKey: 'customer_credit',
        },
        remote,
      ),
    ).toEqual({ kind: 'match', remoteId: '1', by: 'role' });
    expect(
      suggestAccount(
        {
          id: 'e',
          number: '1050',
          name: 'Payments not deposited yet',
          type: 'asset',
          subtype: 'undeposited',
          systemKey: 'undeposited',
        },
        remote,
      ),
    ).toEqual({ kind: 'match', remoteId: '3', by: 'role' });
    expect(
      suggestAccount(
        { id: 'f', number: '6200', name: 'Rent', type: 'expense', subtype: 'expense', systemKey: null },
        remote,
      ),
    ).toEqual({ kind: 'create' });
  });
  it('creates accounts with the matching QuickBooks type', () => {
    expect(remoteAccountKind({ type: 'asset', subtype: 'bank' })).toEqual({
      type: 'Bank',
      subtype: 'Checking',
    });
    expect(remoteAccountKind({ type: 'liability', subtype: 'card' })).toEqual({
      type: 'Credit Card',
      subtype: 'CreditCard',
    });
    expect(remoteAccountKind({ type: 'liability', subtype: 'sales_tax' }).subtype).toBe('SalesTaxPayable');
    expect(remoteAccountKind({ type: 'expense', subtype: 'cost_of_service' }).type).toBe(
      'Cost of Goods Sold',
    );
    expect(remoteAccountKind({ type: 'revenue', subtype: 'revenue' }).type).toBe('Income');
  });
  it('matches customers and vendors by name, then email', () => {
    const parties = [
      { id: '58', name: 'Harbor Roast Collective', email: 'ap@harbor.example', active: true },
      { id: '59', name: 'Something else', email: 'billing@apex.example', active: true },
    ];
    expect(suggestParty({ id: 'x', name: 'harbor roast collective', email: null }, parties)).toEqual({
      kind: 'match',
      remoteId: '58',
      by: 'name',
    });
    expect(suggestParty({ id: 'y', name: 'Apex Threads', email: 'Billing@Apex.example' }, parties)).toEqual({
      kind: 'match',
      remoteId: '59',
      by: 'email',
    });
    expect(suggestParty({ id: 'z', name: 'New One', email: null }, parties)).toEqual({ kind: 'create' });
  });
  it('sends a vendor named like a customer as "Name (vendor)"', () => {
    expect(vendorDisplayName('Apex Threads', ['Harbor', 'apex threads'])).toBe('Apex Threads (vendor)');
    expect(vendorDisplayName('Ridgeway Packaging', ['Harbor'])).toBe('Ridgeway Packaging');
  });
});

describe('the totals check per account (8.6)', () => {
  const mapping = new Map([
    ['L-AR', 'Q-AR'],
    ['L-CC', 'Q-AR'],
    ['L-REV', 'Q-REV'],
    ['L-RE', 'Q-RE'],
  ]);
  it('passes when every matched account moved the same to the cent, adding accounts matched together', () => {
    const result = compareParity({
      ledger: [
        { accountId: 'L-AR', netCents: B(1598566) },
        { accountId: 'L-CC', netCents: B(-100000) },
        { accountId: 'L-REV', netCents: B(-1498566) },
      ],
      remote: [
        { id: 'Q-AR', name: 'A/R', netCents: B(1498566) },
        { id: 'Q-REV', name: 'Revenue', netCents: B(-1498566) },
        { id: 'Q-OTHER', name: 'Not mapped', netCents: B(5) },
      ],
      mapping,
    });
    expect(result.matches).toBe(true);
    expect(result.compared).toBe(3);
  });
  it('lists the accounts that differ, with the difference, and leaves retained earnings out', () => {
    const result = compareParity({
      ledger: [
        { accountId: 'L-REV', netCents: B(-1598566) },
        { accountId: 'L-AR', netCents: B(1598566) },
      ],
      remote: [
        { id: 'Q-REV', name: 'Revenue', netCents: B(-1597700) },
        { id: 'Q-AR', name: 'A/R', netCents: B(1598566) },
        { id: 'Q-RE', name: 'Retained Earnings', netCents: B(999) },
      ],
      mapping,
      skipRemoteIds: new Set(['Q-RE']),
    });
    expect(result.matches).toBe(false);
    expect(result.differences).toEqual([
      {
        remoteId: 'Q-REV',
        name: 'Revenue',
        ledgerCents: B(-1598566),
        remoteCents: B(-1597700),
        differenceCents: B(-866),
        ledgerAccountIds: ['L-REV'],
      },
    ]);
  });
});

describe('QuickBooks faults in plain words', () => {
  it('names the closed month', () => {
    expect(
      plainQboFault('6210', 'Account Period Closed', 'The account period has closed.', '2026-10-14'),
    ).toBe(
      'QuickBooks says the October 2026 books are closed there. Ask your accountant to open it, or change the date in Ledger to an open month.',
    );
  });
  it('explains duplicates and missing references', () => {
    expect(plainQboFault('6140', 'Duplicate Document Number Error', '', null)).toMatch(
      /already has a record with this number/,
    );
    expect(
      plainQboFault(
        '2500',
        'Invalid Reference Id',
        'Invalid Reference Id : Accounts element id 99 not found',
        null,
      ),
    ).toMatch(/gone or inactive/);
    expect(plainQboFault('6000', 'A business validation error has occurred', 'Something new', null)).toBe(
      'QuickBooks refused it: Something new',
    );
  });
});

describe('a setup record QuickBooks already has the number or name of', () => {
  const NUMBER =
    'Business Validation Error: Another account is already using this number. Please use a different number.';
  it('tells a taken number and a taken name from other faults', () => {
    expect(
      duplicateFault(
        '6000',
        'A business validation error has occurred while processing your request',
        NUMBER,
      ),
    ).toBe('number');
    expect(duplicateFault('6240', 'Duplicate Name Exists Error', 'The name supplied already exists.')).toBe(
      'name',
    );
    expect(duplicateFault('6140', 'Duplicate Document Number Error', '')).toBeNull();
    expect(duplicateFault('6000', 'A business validation error has occurred', 'Something new')).toBeNull();
    expect(
      plainQboFault(
        '6000',
        'A business validation error has occurred while processing your request',
        NUMBER,
        null,
      ),
    ).toBe(
      "QuickBooks already has an account with this number. Match Ledger's account to it in Settings, Accounting, or change the number in QuickBooks.",
    );
    expect(
      plainQboFault('6240', 'Duplicate Name Exists Error', 'The name supplied already exists.', null),
    ).toMatch(/^QuickBooks already has a customer, vendor, employee, account or item with this name\./);
  });

  const remote: RemoteAccount[] = [
    { id: '81', name: 'Checking 4d6e4a', number: '1000', type: 'Bank', subtype: 'Checking', active: true },
    { id: '82', name: 'Rent', number: '6000', type: 'Expense', subtype: null, active: true },
    { id: '83', name: 'Storage', number: '4100', type: 'Expense', subtype: null, active: true },
    {
      id: '84',
      name: 'Sales tax clearing',
      number: null,
      type: 'Income',
      subtype: 'ServiceFeeIncome',
      active: true,
    },
    { id: '85', name: 'Old fees', number: '6800', type: 'Expense', subtype: null, active: false },
    {
      id: '86',
      name: 'Payroll to pay',
      number: '9999',
      type: 'Other Current Liability',
      subtype: null,
      active: true,
    },
  ];

  it('matches only the same account: same number, name and type', () => {
    expect(accountClash({ number: '6000', name: 'Rent', type: 'Expense' }, remote)).toEqual({
      kind: 'match',
      remoteId: '82',
      by: 'number',
    });
    expect(accountClash({ number: '', name: 'Sales tax clearing', type: 'Income' }, remote)).toEqual({
      kind: 'match',
      remoteId: '84',
      by: 'name',
    });
  });

  it('parks a number another account holds, with the fix in plain words', () => {
    expect(accountClash({ number: '1000', name: 'Checking bf985d', type: 'Bank' }, remote)).toEqual({
      kind: 'park',
      message:
        "QuickBooks already has account 1000 named Checking 4d6e4a. Map Ledger's Checking bf985d to it in Settings, Accounting, or change the number in QuickBooks.",
    });
  });

  it('never matches an account of another type, and says which type it is', () => {
    expect(accountClash({ number: '4100', name: 'Storage', type: 'Income' }, remote)).toEqual({
      kind: 'park',
      message:
        "QuickBooks already has account 4100 named Storage, and it is an Expense account, not an Income account. Change the number of one of them, in QuickBooks or in Ledger's chart of accounts, then save again.",
    });
  });

  it('parks an inactive account, a name with another number, and a clash it cannot find', () => {
    expect(accountClash({ number: '6800', name: 'Old fees', type: 'Expense' }, remote)).toMatchObject({
      kind: 'park',
      message: expect.stringContaining('inactive there'),
    });
    expect(
      accountClash({ number: '2300', name: 'Payroll to pay', type: 'Other Current Liability' }, remote),
    ).toEqual({
      kind: 'park',
      message:
        "QuickBooks already has an account named Payroll to pay. Map Ledger's Payroll to pay to it in Settings, Accounting, or change the name in QuickBooks.",
    });
    expect(accountClash({ number: '7000', name: 'Nowhere', type: 'Expense' }, remote)).toMatchObject({
      kind: 'park',
      message: expect.stringContaining('could not find which account'),
    });
  });

  it('matches a customer or vendor of the same kind by name; a name the other kind holds parks', () => {
    const vendors = [{ id: '61', name: 'Ridgeway Packaging', email: null, active: true }];
    expect(partyClash('vendor', 'ridgeway packaging', vendors)).toEqual({
      kind: 'match',
      remoteId: '61',
      by: 'name',
    });
    expect(partyClash('customer', 'Clash Roasters', [])).toEqual({
      kind: 'park',
      message:
        'QuickBooks already uses the name Clash Roasters for another customer, vendor or employee, so it cannot add this customer. Match Clash Roasters in Settings, Accounting, or rename one of them in QuickBooks, then send it again.',
    });
  });
});

describe('where the change feed is read from (8.5)', () => {
  it('reads Postgres text and ISO 8601 as the same moment, and nothing else', () => {
    expect(parseInstant('2026-12-02 10:21:47.461-06')!.toISOString()).toBe('2026-12-02T16:21:47.461Z');
    expect(parseInstant('2026-12-02 10:21:47+05:30')!.toISOString()).toBe('2026-12-02T04:51:47.000Z');
    expect(parseInstant('2026-12-02T16:21:47Z')!.toISOString()).toBe('2026-12-02T16:21:47.000Z');
    expect(parseInstant('2026-12-02 16:21')!.toISOString()).toBe('2026-12-02T16:21:00.000Z');
    expect(parseInstant('yesterday')).toBeNull();
    expect(parseInstant(null)).toBeNull();
    expect(isoSeconds(new Date('2026-12-02T16:21:47.999Z'))).toBe('2026-12-02T16:21:47Z');
  });

  const now = new Date('2026-12-02T16:30:00Z');
  it('starts from the last read, sent as ISO 8601', () => {
    expect(changeWindow('2026-12-02 10:21:47.461-06', null, now, 30)).toEqual({
      since: '2026-12-02T16:21:47Z',
      missedBefore: null,
    });
    expect(changeWindow(null, '2026-11-20 08:00:00+00', now, 30)).toEqual({
      since: '2026-11-20T08:00:00Z',
      missedBefore: null,
    });
  });

  it('never reaches further back than the feed keeps, and says from when', () => {
    expect(changeWindow('2026-10-01 00:00:00+00', null, now, 30)).toEqual({
      since: '2026-11-02T17:30:00Z',
      missedBefore: '2026-11-02T17:30:00Z',
    });
  });
});
