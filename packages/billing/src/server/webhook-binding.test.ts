import { describe, expect, it, vi } from 'vitest';
import { processWebhook } from './webhook';
import type { BillingRuntime } from './db';

vi.mock('@kitstak/db/schema', () => ({
  billingEvents: { id: 'id', status: 'status', attempts: 'attempts' },
  stripeCustomers: { orgId: 'org_id', stripeCustomerId: 'stripe_customer_id' },
}));
vi.mock('./audit', () => ({}));
vi.mock('./checkout', () => ({}));
vi.mock('./outbox', () => ({}));
vi.mock('./sync', () => ({
  lockOrgBilling: vi.fn(),
  clearBillingCaches: vi.fn(),
}));

const orgId = '00000000-0000-4000-8000-000000000001';
const input = { rawBody: 'raw', signature: 'fixture', boundOrgId: orgId };

function fixture(options: { bindings: boolean[]; seen?: boolean; fail?: boolean; mismatch?: boolean }) {
  const locks = vi.fn(async (_mode: string) => (options.bindings.shift() ? [{ orgId }] : []));
  const writes: string[] = [];
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: locks }) }) }),
    insert: () => ({
      values: (row: { status: string; orgId: string }) => {
        expect(row.orgId).toBe(orgId);
        writes.push(row.status);
        if (options.fail && row.status === 'processed') throw new Error('synthetic transaction failure');
        return { onConflictDoUpdate: () => ({ returning: async () => [{ id: 'evt_1' }] }) };
      },
    }),
    update: () => ({
      set: () => ({
        where: async () => {
          writes.push('ignored');
        },
      }),
    }),
  };
  const db = {
    select: () => ({ from: () => ({ where: async () => (options.seen ? [{ status: 'processed' }] : []) }) }),
    transaction: async (run: (handle: typeof tx) => Promise<unknown>) => run(tx),
  };
  const rt = {
    db,
    now: () => new Date(0),
    mode: 'stripe_test',
    gateway: {
      kind: 'stripe',
      verifyWebhook: () => ({
        id: 'evt_1',
        type: 'unhandled',
        customerId: 'cus_A',
        orgId: options.mismatch ? 'foreign' : null,
        payload: {},
        platformMode: 'stripe_test',
      }),
    },
  } as unknown as BillingRuntime;
  return { rt, locks, writes };
}

describe('restricted event journal binding', () => {
  it('journals a bound delivery under a shared row lock', async () => {
    const { rt, locks, writes } = fixture({ bindings: [true] });
    expect(await processWebhook(rt, input)).toMatchObject({ status: 200, result: 'ignored' });
    expect(locks).toHaveBeenCalledWith('share');
    expect(writes).toEqual(['processed', 'ignored']);
  });
  it('refuses a binding changed after routing or conflicting metadata', async () => {
    for (const mismatch of [true, false]) {
      const { rt, writes } = fixture({ bindings: [false], mismatch });
      expect(await processWebhook(rt, input)).toMatchObject({ status: 500 });
      expect(writes).toEqual([]);
    }
  });
  it('rechecks before recording a failed attempt after rollback', async () => {
    for (const retained of [true, false]) {
      const { rt, locks, writes } = fixture({ bindings: [true, retained], fail: true });
      expect(await processWebhook(rt, input)).toMatchObject({ status: 500 });
      expect(locks).toHaveBeenCalledTimes(2);
      expect(writes).toEqual(retained ? ['processed', 'failed'] : ['processed']);
    }
  });
  it('preserves replay idempotency', async () => {
    const { rt, writes } = fixture({ bindings: [], seen: true });
    expect(await processWebhook(rt, input)).toMatchObject({ status: 200, result: 'duplicate' });
    expect(writes).toEqual([]);
  });
});
