import { setupCore, setFields, revoke, restore } from './core-field-grants';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { AppDb } from '@/server/api/db';
import { seededDb, type SeededDb } from './fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
const { defineRoute } = await import('@/server/api/define-route');
const { listResult } = await import('@/server/api/envelope');
const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');

const payload = {
  tracking: 'fixture',
  shippingCost: 49,
  carrier_account_number: 'A123',
  carrierAccounts: [{ label: 'Test account' }],
  rateShoppingName: 'Test quote',
  'shipment.rateQuotes.amount': 15,
  lines: [{ sku: 'DEMO', labelCost: 7, payorAccountNumber: 'A456', isRateShopped: true }],
};
const endpoint = defineRoute({
  permission: 'fulfillment.shipment_orders.view',
  handler: async () =>
    listResult([payload], { page: 1, pageSize: 1, total: 1, totals: { carrierCost: 49, units: 2 } }),
});

// The three independent expectations are literal fixture values, not calculated
// with the application's field catalog, permission resolver or redactor.
const cost = 'carrier_cost';
const account = 'carrier_account_data';
const rates = 'rate_shopping_data';
const showCost = { shippingCost: 49, labelCost: 7, carrierCost: 49 };
const hideCost = { shippingCost: null, labelCost: null, carrierCost: null };
const showAccount = {
  carrier_account_number: 'A123',
  carrierAccounts: [{ label: 'Test account' }],
  payorAccountNumber: 'A456',
};
const hideAccount = { carrier_account_number: null, carrierAccounts: [], payorAccountNumber: null };
const showRates = { rateShoppingName: 'Test quote', amount: 15, isRateShopped: true };
const hideRates = { rateShoppingName: null, amount: null, isRateShopped: null };

describe('WMS Core populated defineRoute JSON field restrictions', () => {
  let cookie: string;
  beforeAll(async () => {
    current = await seededDb();
    await setupCore(current);
    cookie = await signInCookieForUser(current.db, current.ids.viewer);
  }, 120000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (current) {
      forgetSignInCookies(current.db);
      await current.close();
    }
  });
  const cases = [
    ['none', [], showCost, showAccount, showRates],
    ['cost', [cost], hideCost, showAccount, showRates],
    ['account', [account], showCost, hideAccount, showRates],
    ['rates', [rates], showCost, showAccount, hideRates],
    ['cost and account', [cost, account], hideCost, hideAccount, showRates],
    ['cost and rates', [cost, rates], hideCost, showAccount, hideRates],
    ['account and rates', [account, rates], showCost, hideAccount, hideRates],
    ['all', [cost, account, rates], hideCost, hideAccount, hideRates],
  ] as const;
  for (const [name, denials, c, a, r] of cases) {
    it(
      name,
      async () => {
        await setFields(current, denials);
        const res = await endpoint(
          new NextRequest('http://localhost:3000/api/orders', {
            method: 'GET',
            headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie },
          }),
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        if (denials.length === 0) expect(body).not.toHaveProperty('hiddenFields');
        else expect([...body.hiddenFields].sort()).toStrictEqual([...denials].sort());
        expect(body.success).toBe(true);
        expect(body.data).toStrictEqual([
          {
            tracking: 'fixture',
            shippingCost: c.shippingCost,
            carrier_account_number: a.carrier_account_number,
            carrierAccounts: a.carrierAccounts,
            rateShoppingName: r.rateShoppingName,
            'shipment.rateQuotes.amount': r.amount,
            lines: [
              {
                sku: 'DEMO',
                labelCost: c.labelCost,
                payorAccountNumber: a.payorAccountNumber,
                isRateShopped: r.isRateShopped,
              },
            ],
          },
        ]);
        expect(body.meta).toStrictEqual({
          page: 1,
          pageSize: 1,
          total: 1,
          totals: { carrierCost: c.carrierCost, units: 2 },
        });
      },
      120000,
    );
  }
  it('removing the Core grant denies the next request', async () => {
    await revoke(current);
    try {
      const res = await endpoint(
        new NextRequest('http://localhost:3000/api/orders', {
          method: 'GET',
          headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie },
        }),
      );
      expect(res.status).toBe(403);
    } finally {
      await restore(current);
    }
  });
});
