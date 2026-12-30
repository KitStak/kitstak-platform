/**
 * Shared CRM deal facts (SPEC 6.2): the pure row parser, and the SQL against a throwaway CRM board
 * when the CRM tables exist.
 */
import { isWonStage } from '@kitstak/programs-engine/deal';
import { sql } from 'drizzle-orm';
import { readAccountSummaries, readDealSummaries, wonLabel } from './crm-read';
import { requestOrder, fulfillOrder } from './order-requests';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dealFacts, dealFactsFromRow, dealFactsMany, toDealRates, type CrmDealRow } from './crm-deal-facts';
import { queryRows } from './programs/executor';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const stageColumn = {
  key: 'stage',
  title: 'Stage',
  type: 'status',
  settings: {
    labels: [
      { id: 'lead', name: 'Lead' },
      { id: 'won', name: 'Won', isDone: true },
      { id: 'closed_won', name: 'Closed won' },
      { id: 'later', name: 'Won back later', isDone: false },
      { id: 'gone', name: 'Lost', isDone: true },
    ],
  },
};
const columns = [
  { key: 'name', title: 'Deal', type: 'name', settings: {} },
  stageColumn,
  { key: 'deal_value', title: 'Deal value', type: 'currency', settings: {} },
  { key: 'close_date', title: 'Expected close', type: 'date', settings: {} },
  { key: 'price_kit', title: 'Price per kit', type: 'number', settings: {} },
  { key: 'monthly_fee', title: 'Monthly fee', type: 'currency', settings: {} },
  { key: 'setup', title: 'Setup fee', type: 'currency', settings: {} },
  { key: 'min', title: 'Monthly minimum', type: 'currency', settings: {} },
  { key: 'term_months', title: 'Contract length', type: 'number', settings: {} },
];

const row = (values: Record<string, unknown>, extra: Partial<CrmDealRow> = {}): CrmDealRow => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Winter liner add on',
  board_kind: 'deals',
  values,
  columns,
  account_id: '22222222-2222-4222-8222-222222222222',
  account_name: 'Gripwell Safety Supply',
  core_customer_id: null,
  ...extra,
});

describe('dealFactsFromRow', () => {
  it('reads value, currency, stage, close date, account and rates', () => {
    const facts = dealFactsFromRow(
      row({
        stage: { labelId: 'won' },
        deal_value: { amount: 386400, currency: 'usd' },
        close_date: { date: '2026-10-30' },
        price_kit: 1.95,
        monthly_fee: { amount: 1500, currency: 'USD' },
        setup: { amount: '2,500', currency: 'USD' },
        min: { amount: 30000, currency: 'USD' },
        term_months: 12,
      }),
    );
    expect(facts).toMatchObject({
      boardKind: 'deal',
      valueCents: BigInt(38640000),
      currency: 'USD',
      won: true,
      stageLabel: 'Won',
      closeDate: '2026-10-30',
      accountItemId: '22222222-2222-4222-8222-222222222222',
      accountName: 'Gripwell Safety Supply',
    });
    expect(facts.rates).toEqual({
      unitPrice: '1.9500',
      monthlyFeeCents: BigInt(150000),
      setupFeeCents: BigInt(250000),
      monthlyMinimumCents: BigInt(3000000),
      termMonths: 12,
    });
    expect(toDealRates(facts.rates)).toEqual({
      unitPrice: '1.9500',
      monthlyFeeCents: BigInt(150000),
      setupFeeCents: BigInt(250000),
      monthlyMinimumCents: BigInt(3000000),
      termMonths: 12,
    });
  });

  it('uses the shared won rule (done flag first, then the word won)', () => {
    expect(dealFactsFromRow(row({ stage: { labelId: 'closed_won' } })).won).toBe(true);
    expect(dealFactsFromRow(row({ stage: { labelId: 'later' } })).won).toBe(false);
    expect(dealFactsFromRow(row({ stage: { labelId: 'lead' } })).won).toBe(false);
    expect(dealFactsFromRow(row({})).won).toBe(false);
  });

  it('leaves out what it cannot read instead of guessing', () => {
    const facts = dealFactsFromRow(
      row({ deal_value: { amount: '1,23' }, price_kit: 'call us', term_months: 0, close_date: 'soon' }),
    );
    expect(facts.valueCents).toBeNull();
    expect(facts.currency).toBeNull();
    expect(facts.closeDate).toBeNull();
    expect(facts.rates).toEqual({});
  });

  it('reads a unit price by the same grouping rule as the money columns', () => {
    for (const bad of ['1,95', '1.234,56', '1,2,3']) {
      const facts = dealFactsFromRow(row({ price_kit: bad, monthly_fee: { amount: bad } }));
      expect(facts.rates.unitPrice, bad).toBeUndefined();
      expect(facts.rates.monthlyFeeCents, bad).toBeUndefined();
    }
    expect(dealFactsFromRow(row({ price_kit: '$1,234.5678' })).rates.unitPrice).toBe('1234.5678');
    expect(dealFactsFromRow(row({ price_kit: ' 1.95 ' })).rates.unitPrice).toBe('1.9500');
  });

  it('never reads 1,95 as 195: a decimal comma, extra decimals or a negative rate are refused, not guessed', () => {
    // The engine import rules for a rate: commas group thousands only, at most 4 decimals, not below 0.
    for (const bad of ['1,95', '2,5', '0,75', '1.95000001', '1.23456', '-1.95', '1,95 USD', 1.23456, -2]) {
      expect(dealFactsFromRow(row({ price_kit: bad })).rates.unitPrice, String(bad)).toBeUndefined();
    }
    expect(dealFactsFromRow(row({ price_kit: '1,950' })).rates.unitPrice).toBe('1950.0000');
    expect(dealFactsFromRow(row({ price_kit: '1.2345' })).rates.unitPrice).toBe('1.2345');
    expect(dealFactsFromRow(row({ price_kit: '1.9500' })).rates.unitPrice).toBe('1.9500');
    expect(dealFactsFromRow(row({ price_kit: 0.1 })).rates.unitPrice).toBe('0.1000');
  });

  it('reads the contract length as whole months only', () => {
    expect(dealFactsFromRow(row({ term_months: '12 months' })).rates.termMonths).toBe(12);
    expect(dealFactsFromRow(row({ term_months: ' 24 ' })).rates.termMonths).toBe(24);
    for (const bad of ['1,2', '1.5', '12 weeks', 'a year', 0, 1.5, '1e5', '$-5', '2-3', '-12', '12mo3']) {
      expect(dealFactsFromRow(row({ term_months: bad })).rates.termMonths, String(bad)).toBeUndefined();
    }
  });

  it('refuses a value or fee too large for the money columns instead of storing it', () => {
    const facts = dealFactsFromRow(
      row({
        deal_value: { amount: 1e30 },
        min: { amount: 1e30 },
        monthly_fee: '10000000000000',
        setup: 1e13 - 1,
      }),
    );
    expect(facts.valueCents).toBeNull();
    expect(facts.rates.monthlyMinimumCents).toBeUndefined();
    expect(facts.rates.monthlyFeeCents).toBeUndefined();
    expect(facts.rates.setupFeeCents).toBe(BigInt(1e13 - 1) * BigInt(100));
  });

  it('reads an account as its own account', () => {
    const facts = dealFactsFromRow(
      row(
        {},
        {
          board_kind: 'accounts',
          name: 'Gripwell Safety Supply',
          columns: [],
          account_id: null,
          account_name: null,
          core_customer_id: '33333333-3333-4333-8333-333333333333',
        },
      ),
    );
    expect(facts).toMatchObject({
      boardKind: 'account',
      accountItemId: '11111111-1111-4111-8111-111111111111',
      accountName: 'Gripwell Safety Supply',
      valueCents: null,
      won: false,
    });
  });
});

const ready = await databaseReady([
  'core.organization',
  'crm.items',
  'crm.columns',
  'crm.boards',
  'crm.groups',
  'crm.workspaces',
  'crm.customer_links',
  'core.customers',
]);

describe.skipIf(!ready)('dealFacts (database)', () => {
  let org: TestOrg;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    org = await createTestOrg('deal-facts');
    const [workspace] = await org.query<{ id: string }>(
      `insert into crm.workspaces (org_id, name, position) values ($1, 'Sales', 'a0') returning id`,
      [org.orgId],
    );
    const board = async (kind: string) =>
      (
        await org.query<{ id: string }>(
          `insert into crm.boards (org_id, workspace_id, name, kind, position) values ($1, $2, $3, $4, 'a0') returning id`,
          [org.orgId, workspace!.id, kind, kind],
        )
      )[0]!.id;
    const deals = await board('deals');
    const accounts = await board('accounts');
    const group = async (boardId: string) =>
      (
        await org.query<{ id: string }>(
          `insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'Open', 'a0') returning id`,
          [org.orgId, boardId],
        )
      )[0]!.id;
    const dealGroup = await group(deals);
    const accountGroup = await group(accounts);
    let position = 0;
    for (const column of columns) {
      await org.query(
        `insert into crm.columns (org_id, board_id, key, title, type, settings, position) values ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [
          org.orgId,
          deals,
          column.key,
          column.title,
          column.type,
          JSON.stringify(column.settings),
          `a${position++}`,
        ],
      );
    }
    const [account] = await org.query<{ id: string }>(
      `insert into crm.items (org_id, board_id, group_id, name, position) values ($1, $2, $3, 'Gripwell Safety Supply', 'a0') returning id`,
      [org.orgId, accounts, accountGroup],
    );
    ids.account = account!.id;
    await org.query(
      `insert into crm.columns (org_id,board_id,key,title,type,settings,position)
       values ($1,$2,'health','Health','status','{"labels":[{"id":"ok","name":"Healthy"}]}','a0')`,
      [org.orgId, accounts],
    );
    await org.query(`update crm.items set values='{"health":{"labelId":"ok"}}' where org_id=$1 and id=$2`, [
      org.orgId,
      ids.account,
    ]);
    const [customer] = await org.query<{ id: string }>(
      `insert into core.customers (org_id, name, code) values ($1, 'Gripwell Safety Supply', 'GRIP') returning id`,
      [org.orgId],
    );
    ids.customer = customer!.id;
    await org.query(
      `insert into crm.customer_links (core_customer_id, org_id, board_id, item_id) values ($1, $2, $3, $4)`,
      [customer!.id, org.orgId, accounts, account!.id],
    );
    const deal = async (name: string, values: Record<string, unknown>) =>
      (
        await org.query<{ id: string }>(
          `insert into crm.items (org_id, board_id, group_id, name, position, values) values ($1, $2, $3, $4, 'a1', $5::jsonb) returning id`,
          [org.orgId, deals, dealGroup, name, JSON.stringify(values)],
        )
      )[0]!.id;
    const [recent] = await org.query<{ date: string }>(`select (current_date - 5)::text as date`);
    ids.won = await deal('Winter liner add on', {
      close_date: { date: recent!.date },
      stage: { labelId: 'won' },
      deal_value: { amount: 386400, currency: 'USD' },
      account: { itemIds: [account!.id] },
      price_kit: 1.95,
      term_months: 12,
    });
    ids.lost = await deal('Discontinued', {
      stage: { labelId: 'closed_lost' },
      deal_value: { amount: '1.125' },
    });
    ids.gone = await deal('Went elsewhere', {
      close_date: { date: recent!.date },
      stage: { labelId: 'gone' },
    });
    ids.legacy = await deal('Legacy name', { stage: { labelId: 'closed_won' } });
    ids.open = await deal('Spring gloves', {
      stage: { labelId: 'lead' },
      deal_value: { amount: 1000, currency: 'EUR' },
    });
  });
  afterAll(async () => {
    await org?.destroy();
  });

  it('projects scoped board summaries with explicit done labels, rounded cents, account health and optional links', async () => {
    const search = { kind: 'search', query: '', limit: 12 } as const;
    const deals = await readDealSummaries(org.db, org.orgId, true, search);
    expect(deals[0]).toMatchObject({
      id: ids.won,
      won: true,
      lost: false,
      valueCents: 38640000,
      accountItemId: ids.account,
      coreCustomerId: ids.customer,
    });
    expect(deals.find((d) => d.id === ids.lost)).toMatchObject({ won: false, lost: true, valueCents: 113 });
    expect(deals.find((d) => d.id === ids.gone)).toMatchObject({ stage: 'Lost', won: false, lost: true });
    expect(deals.find((d) => d.id === ids.legacy)).toMatchObject({
      stage: 'Closed won',
      won: false,
      lost: false,
    });
    expect(await readDealSummaries(org.db, org.orgId, true, { kind: 'won' })).toEqual([deals[0]]);
    expect(await readDealSummaries(org.db, org.orgId, true, { ...search, query: 'Gripwell' })).toEqual([
      deals[0],
    ]);
    expect(
      await readDealSummaries(org.db, org.orgId, false, { kind: 'ids', ids: ['bad', ids.won!] }),
    ).toEqual([{ ...deals[0], coreCustomerId: null }]);
    expect(await readAccountSummaries(org.db, org.orgId, true, [ids.account!])).toMatchObject([
      { health: 'Healthy', coreCustomerId: ids.customer },
    ]);
    const other = crypto.randomUUID();
    expect(await readDealSummaries(org.db, other, true, search)).toEqual([]);
    expect(await readAccountSummaries(org.db, other, true, [ids.account!])).toEqual([]);
  });

  it('reads a lost stage the same in the database and in code, marked done or not (F-254)', async () => {
    expect((await dealFacts(org.db, org.orgId, ids.gone!))?.won).toBe(false);
    const names = [
      'Lost',
      'closed_lost',
      'Closed-lost',
      'DEAD',
      'Disqualified',
      'Won',
      'Deadline',
      'Done',
      '',
    ];
    for (const name of names)
      for (const isDone of [true, false]) {
        const label = { id: 'a1', name, isDone };
        const [found] = await queryRows<{ won: boolean }>(
          org.db,
          sql`select ${wonLabel(sql`${JSON.stringify(label)}::jsonb`)} as won`,
        );
        expect([name, isDone, found?.won]).toEqual([name, isDone, isDone && isWonStage(label)]);
      }
  });

  it('guesses no account when a deal names two, and names none that is archived (F-248)', async () => {
    const read = async () =>
      (await readDealSummaries(org.db, org.orgId, true, { kind: 'ids', ids: [ids.won!] }))[0];
    const none = { accountItemId: null, accountName: null, coreCustomerId: null };
    const setAccounts = (itemIds: string[]) =>
      org.query(
        `update crm.items set values = jsonb_set(values, '{account,itemIds}', $2::jsonb) where id = $1`,
        [ids.won, JSON.stringify(itemIds)],
      );
    const archive = (on: boolean) =>
      org.query('update crm.items set archived_at = case when $2 then now() end where id = $1', [
        ids.account,
        on,
      ]);
    try {
      await setAccounts([ids.account!, ids.open!]);
      expect(await read()).toMatchObject(none);
      await setAccounts([ids.account!]);
      expect(await read()).toMatchObject({ accountItemId: ids.account, coreCustomerId: ids.customer });
      await archive(true);
      expect(await read()).toMatchObject(none);
    } finally {
      await setAccounts([ids.account!]);
      await archive(false);
    }
  });

  it('filters won summaries by close date within the requested day window', async () => {
    const recent = (sinceDays: number) =>
      readDealSummaries(org.db, org.orgId, true, { kind: 'won', sinceDays });
    expect(await recent(7)).toMatchObject([{ id: ids.won }]);
    expect(await recent(2)).toEqual([]);
  });

  it('reads a won deal with its account and core customer', async () => {
    const facts = await dealFacts(org.db, org.orgId, ids.won!);
    expect(facts).toMatchObject({
      name: 'Winter liner add on',
      boardKind: 'deal',
      valueCents: BigInt(38640000),
      currency: 'USD',
      won: true,
      accountItemId: ids.account,
      accountName: 'Gripwell Safety Supply',
      coreCustomerId: ids.customer,
      rates: { unitPrice: '1.9500', termMonths: 12 },
    });
  });

  it('reads many in the order asked and skips unknown ids and other orgs', async () => {
    const many = await dealFactsMany(org.db, org.orgId, [
      ids.open!,
      '00000000-0000-4000-8000-000000000000',
      ids.won!,
      ids.account!,
    ]);
    expect(many.map((facts) => [facts.itemId, facts.boardKind, facts.won, facts.currency])).toEqual([
      [ids.open, 'deal', false, 'EUR'],
      [ids.won, 'deal', true, 'USD'],
      [ids.account, 'account', false, null],
    ]);
    expect(many[2]?.coreCustomerId).toBe(ids.customer);
    expect(await dealFacts(org.db, '00000000-0000-4000-8000-000000000001', ids.won!)).toBeNull();
  });
  it('rejects an edited deal even while it remains won and allows a fresh handoff', async () => {
    const req = {
      orgId: org.orgId,
      userId: org.userId,
      customerId: ids.customer!,
      sourceId: ids.won!,
      source: 'deal' as const,
    };
    const old = await requestOrder(org.db, req);
    expect(old?.issued).toBe(true);
    await org.query(
      "update crm.items set values=jsonb_set(values,'{term_months}','13'::jsonb) where id=$1 and org_id=$2",
      [ids.won, org.orgId],
    );
    let created = 0;
    const send = (id: string) =>
      org.db.transaction((tx) =>
        fulfillOrder(tx, req, 'deal', id, req.customerId, async () => {
          created++;
          return { id: crypto.randomUUID() };
        }),
      );
    expect(await send(old!.id)).toBeNull();
    expect(created).toBe(0);
    const fresh = await requestOrder(org.db, req);
    expect(fresh?.id).not.toBe(old!.id);
    expect(await send(fresh!.id)).toBeTruthy();
    expect(await send(fresh!.id)).toBeNull();
    expect(created).toBe(1);
  });
});
