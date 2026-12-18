/**
 * Crew people against a fake database (no Postgres needed): the count on the floor, the limit check
 * Crew calls before it adds people, and the checkout floor. The SQL is read back through the
 * Postgres dialect so the test can see what was asked.
 */
import { describe, expect, it } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { normalizeSelection, PRODUCT_IDS, type ProductId } from '../catalog';
import { derivePlanState, type PlanStateInput } from '../plan-state';
import type { BillingReadDb } from './db';
import { belowUsageMessage } from './checkout';
import { describePlanChange } from './changes';
import {
  checkPeopleAvailable,
  checkSeatAvailable,
  checkWarehouseAvailable,
  countPeopleOnFloor,
} from './usage';

const ORG = '33333333-3333-4333-8333-333333333333';
const dialect = new PgDialect();

interface FakeOptions {
  /** The billing_subscriptions row livePlan reads, or null for none. */
  readonly plan: {
    status: string;
    interval: 'monthly' | 'yearly';
    seats: number;
    warehouses: number;
    people: number;
    products: ProductId[];
  } | null;
  /** null: no crew schema in this database. */
  readonly onFloor: number | null;
  readonly failCount?: boolean;
}

function fakeDb(options: FakeOptions) {
  const asked: { sql: string; params: unknown[] }[] = [];
  const db = {
    select: () => ({
      from: () => ({
        where: async () =>
          options.plan
            ? [
                {
                  status: options.plan.status,
                  interval: options.plan.interval,
                  seats: options.plan.seats,
                  warehouses: options.plan.warehouses,
                  people: options.plan.people,
                  items: options.plan.products.map((product) => ({ product, quantity: 1 })),
                },
              ]
            : [],
      }),
    }),
    execute: async (statement: SQL) => {
      const query = dialect.sqlToQuery(statement);
      asked.push({ sql: query.sql, params: query.params });
      if (query.sql.includes('to_regclass')) return { rows: [{ installed: options.onFloor !== null }] };
      if (options.failCount) throw new Error('permission denied for schema crew');
      return { rows: [{ count: String(options.onFloor ?? 0) }] };
    },
  };
  return { db: db as unknown as BillingReadDb, asked };
}

const crewPlan = (
  people: number,
  interval: 'monthly' | 'yearly' = 'monthly',
  products: ProductId[] = ['crew'],
) => ({
  status: 'active',
  interval,
  seats: 1,
  warehouses: 1,
  people,
  products,
});

describe('countPeopleOnFloor', () => {
  it('counts active people in Crew on the day, temps included, and passes the org and the date as values', async () => {
    const { db, asked } = fakeDb({ plan: null, onFloor: 12 });
    await expect(countPeopleOnFloor(db, ORG, { onDate: '2026-12-02' })).resolves.toBe(12);
    const count = asked.find((entry) => entry.sql.includes('FROM crew.people'))!;
    expect(count.sql).toContain("status = 'active'");
    expect(count.sql).toContain('deleted_at IS NULL');
    expect(count.sql).toContain('is_sample = false');
    expect(count.params).toEqual([ORG, '2026-12-02', '2026-12-02']);
  });

  it('uses today (UTC) when no date is given', async () => {
    const { db, asked } = fakeDb({ plan: null, onFloor: 3 });
    await countPeopleOnFloor(db, ORG, { now: new Date('2026-12-02T23:30:00.000Z') });
    expect(asked.at(-1)?.params).toEqual([ORG, '2026-12-02', '2026-12-02']);
  });

  it('is null when Crew is not in this database, when the read fails, or for a bad org id or date', async () => {
    await expect(countPeopleOnFloor(fakeDb({ plan: null, onFloor: null }).db, ORG)).resolves.toBeNull();
    await expect(
      countPeopleOnFloor(fakeDb({ plan: null, onFloor: 4, failCount: true }).db, ORG),
    ).resolves.toBeNull();
    const { db, asked } = fakeDb({ plan: null, onFloor: 4 });
    await expect(countPeopleOnFloor(db, 'not-a-uuid')).resolves.toBeNull();
    await expect(countPeopleOnFloor(db, ORG, { onDate: '2026-12-02; drop table x' })).resolves.toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('checkPeopleAvailable', () => {
  it('always ok with no plan, in a trial row that is not live, and when Crew is not paid for', async () => {
    await expect(
      checkPeopleAvailable(fakeDb({ plan: null, onFloor: 999 }).db, { orgId: ORG, adding: 5 }),
    ).resolves.toEqual({ ok: true });
    await expect(
      checkPeopleAvailable(fakeDb({ plan: { ...crewPlan(2), status: 'canceled' }, onFloor: 9 }).db, {
        orgId: ORG,
        adding: 1,
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(2, 'monthly', ['crm', 'ledger']), onFloor: 9 }).db, {
        orgId: ORG,
        adding: 1,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it('ok while the people on the floor plus the new ones fit the plan', async () => {
    const { db } = fakeDb({ plan: crewPlan(10), onFloor: 8 });
    await expect(checkPeopleAvailable(db, { orgId: ORG, adding: 2 })).resolves.toEqual({ ok: true });
    await expect(checkPeopleAvailable(db, { orgId: ORG, adding: -4 })).resolves.toEqual({ ok: true });
  });

  it('says what one more person costs when the plan is full', async () => {
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(10), onFloor: 10 }).db, { orgId: ORG, adding: 1 }),
    ).resolves.toEqual({
      ok: false,
      code: 'people_limit',
      // Crew alone: 11 x $7 - 10 x $7 = $7.00.
      message: 'Your plan covers 10 people. Add one more for $7.00 more per month.',
      paid: 10,
      used: 10,
    });
    // A plan for 1 person still pays for 5 (the Crew minimum). Yearly, next to Ledger: Ledger $169 is the
    // largest app, so Crew is at its yearly bundle price, $7 x 12 x 0.85 x 0.8 = $57.12 a person.
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(1, 'yearly', ['crew', 'ledger']), onFloor: 5 }).db, {
        orgId: ORG,
        adding: 1,
      }),
    ).resolves.toEqual({
      ok: false,
      code: 'people_limit',
      message: 'Your plan covers 5 people. Add one more for $57.12 more per year.',
      paid: 5,
      used: 5,
    });
  });

  it('one more person that makes Crew the largest app costs the real difference in the bill', async () => {
    // Crew 24 x $7 = $168 is under Ledger $169: Crew is at $5.60, Ledger at $169. Total 24 x $5.60 + $169 = $303.40.
    // With 25: Crew 25 x $7 = $175 is now the largest, so Crew pays $7 and Ledger $135.20. Total $175 + $135.20 = $310.20.
    // One more person adds $310.20 - $303.40 = $6.80.
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(24, 'monthly', ['crew', 'ledger']), onFloor: 24 }).db, {
        orgId: ORG,
        adding: 1,
      }),
    ).resolves.toEqual({
      ok: false,
      code: 'people_limit',
      message: 'Your plan covers 24 people. Add one more for $6.80 more per month.',
      paid: 24,
      used: 24,
    });
  });

  it('a plan for fewer than 5 people covers 5, because Crew charges for at least 5', async () => {
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(2), onFloor: 4 }).db, { orgId: ORG, adding: 1 }),
    ).resolves.toEqual({ ok: true });
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(2), onFloor: 5 }).db, { orgId: ORG, adding: 1 }),
    ).resolves.toEqual({
      ok: false,
      code: 'people_limit',
      // 6 x $7 - 5 x $7 = $7.00.
      message: 'Your plan covers 5 people. Add one more for $7.00 more per month.',
      paid: 5,
      used: 5,
    });
  });

  it('with no Crew tables nobody is on the floor yet', async () => {
    // A plan for 3 covers 5, the Crew minimum.
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(3), onFloor: null }).db, { orgId: ORG, adding: 5 }),
    ).resolves.toEqual({ ok: true });
    await expect(
      checkPeopleAvailable(fakeDb({ plan: crewPlan(3), onFloor: null }).db, { orgId: ORG, adding: 6 }),
    ).resolves.toMatchObject({
      ok: false,
      used: 0,
      paid: 5,
    });
  });

  it('does not change the warehouse or seat checks', async () => {
    const { db } = fakeDb({ plan: crewPlan(3), onFloor: 3 });
    await expect(checkWarehouseAvailable(db, { orgId: ORG, adding: 1 })).resolves.toEqual({ ok: true });
  });
});

describe('the seat limit of a flat app names the app', () => {
  it('Ledger alone covers 5 seats', async () => {
    const plan = {
      status: 'active',
      interval: 'monthly' as const,
      seats: 1,
      warehouses: 1,
      people: 1,
      products: ['ledger'] as ProductId[],
    };
    const { db } = fakeDb({ plan, onFloor: null });
    // countBillableSeats reads members through select(); the fake answers the plan row, which has no role.
    const seatDb = {
      ...db,
      select: (fields: Record<string, unknown>) =>
        'role' in fields
          ? { from: () => ({ where: async () => Array.from({ length: 5 }, () => ({ role: 'member' })) }) }
          : 'email' in fields
            ? { from: () => ({ where: async () => [] }) }
            : (db as unknown as { select: () => unknown }).select(),
    } as unknown as BillingReadDb;
    await expect(
      checkSeatAvailable(seatDb, { orgId: ORG, adding: 1, role: 'member' }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'seat_limit',
      message: 'Ledger covers up to 5 seats. For a bigger team, talk to us.',
      pulseOnly: true,
    });
  });
});

function state(usage: PlanStateInput['usage']) {
  const entitlements = {} as Record<ProductId, null>;
  for (const id of PRODUCT_IDS) entitlements[id] = null;
  return derivePlanState({
    orgId: ORG,
    mode: 'test_gateway',
    now: new Date('2026-12-02T12:00:00.000Z'),
    account: null,
    subscription: null,
    entitlements,
    usage,
  });
}

describe('checkout floor for Crew', () => {
  it('cannot pick fewer people than are active in Crew today', () => {
    const today = state({ seatsUsed: 1, pendingInvites: 0, warehousesUsed: null, peopleUsed: 30 });
    const crew = (people: number) => normalizeSelection({ products: ['crew'], people });
    expect(belowUsageMessage(crew(29), today)).toBe('You have 30 people in Crew. Pick 30 or more.');
    expect(belowUsageMessage(crew(30), today)).toBeNull();
    // Without Crew in the cart the people count does not matter.
    expect(belowUsageMessage(normalizeSelection({ products: ['ledger'], people: 1 }), today)).toBeNull();
    // No Crew tables: no floor.
    expect(
      belowUsageMessage(crew(1), state({ seatsUsed: 1, pendingInvites: 0, warehousesUsed: null })),
    ).toBeNull();
  });

  it('Ledger and Pulse name themselves when the team is bigger than they cover', () => {
    const big = state({ seatsUsed: 7, pendingInvites: 0, warehousesUsed: null });
    expect(belowUsageMessage(normalizeSelection({ products: ['ledger'] }), big)).toBe(
      'Ledger covers up to 5 seats and you have 7 people. For a bigger team, talk to us.',
    );
    expect(belowUsageMessage(normalizeSelection({ products: ['pulse', 'ledger'] }), big)).toBe(
      'Pulse and Ledger cover up to 5 seats and you have 7 people. For a bigger team, talk to us.',
    );
    expect(belowUsageMessage(normalizeSelection({ products: ['pulse'] }), big)).toBe(
      'Pulse covers up to 5 seats and you have 7 people. For a bigger team, talk to us.',
    );
  });
});

describe('describePlanChange: people', () => {
  const plan = (people: number, products: ProductId[] = ['crew']) => normalizeSelection({ products, people });

  it('says how many people were added or removed, and what the plan is now', () => {
    expect(describePlanChange('Maya Chen', plan(10), plan(14))).toBe(
      'Maya Chen added 4 people. The plan is now 14 people.',
    );
    expect(describePlanChange('Maya Chen', plan(10), plan(9))).toBe(
      'Maya Chen removed 1 person. The plan is now 9 people.',
    );
    expect(describePlanChange('Maya Chen', plan(2), plan(1))).toBe(
      'Maya Chen removed 1 person. The plan is now 1 person.',
    );
  });

  it('says nothing about people when Crew is added or removed', () => {
    expect(describePlanChange('Maya Chen', plan(1, ['ledger']), plan(25, ['crew', 'ledger']))).toBe(
      'Maya Chen added Crew.',
    );
    expect(describePlanChange('Maya Chen', plan(25, ['crew', 'ledger']), plan(1, ['ledger']))).toBe(
      'Maya Chen removed Crew.',
    );
    expect(describePlanChange('Maya Chen', plan(5, ['ledger']), plan(9, ['ledger']))).toBe(
      'Maya Chen confirmed the plan.',
    );
  });
});

// T-07 TC-7. Hold the other two quantities at usage while lowering one.
it.each(['seats', 'warehouses', 'people'] as const)('all apps keep the %s usage floor', (quantity) => {
  const today = state({ seatsUsed: 9, pendingInvites: 1, warehousesUsed: 3, peopleUsed: 30 });
  const floor = { seats: 10, warehouses: 3, people: 30 };
  const choose = (delta: number) =>
    normalizeSelection({ products: [...PRODUCT_IDS], ...floor, [quantity]: floor[quantity] + delta });
  expect(belowUsageMessage(choose(1), today)).toBeNull();
  expect(belowUsageMessage(choose(-1), today)).not.toBeNull();
  expect(belowUsageMessage(choose(0), today)).toBeNull();
});
