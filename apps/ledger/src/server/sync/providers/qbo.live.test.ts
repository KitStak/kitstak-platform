/**
 * The live QuickBooks sandbox suite (docs/ledger/SPEC.md 14 "a live sandbox suite runs in CI only
 * when QBO_* secrets are set"). It skips cleanly without them. With them it signs in with a sandbox
 * refresh token and proves, against a real sandbox company: the company and its accounts read, a
 * journal entry created with a request id, the same request id answered with the first result (no
 * second record), an update with Id and SyncToken, a stale SyncToken refused, a delete, the change
 * feed and the trial balance.
 *
 * Secrets: QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_SANDBOX_REALM_ID, QBO_SANDBOX_REFRESH_TOKEN
 * (from the Intuit OAuth playground for a sandbox company). Never production keys.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Connection, SyncDoc } from '../types';
import { QboProvider } from './qbo';
import type { QboRefs } from './qbo-map';

const env = process.env;
const live = Boolean(env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET && env.QBO_SANDBOX_REALM_ID && env.QBO_SANDBOX_REFRESH_TOKEN);

describe.skipIf(!live)('QuickBooks Online sandbox (live)', () => {
  const provider = new QboProvider({ clientId: env.QBO_CLIENT_ID ?? '', clientSecret: env.QBO_CLIENT_SECRET ?? '', redirectUri: env.QBO_REDIRECT_URI ?? 'http://localhost:3700/api/v1/oauth/qbo/callback', environment: 'sandbox' });
  let conn: Connection;

  it('signs in with the refresh token and reads the company and its accounts', async () => {
    const tokens = await provider.refresh({ realmId: env.QBO_SANDBOX_REALM_ID!, tokens: { accessToken: '', refreshToken: env.QBO_SANDBOX_REFRESH_TOKEN!, accessExpiresAt: '', refreshExpiresAt: '' } });
    conn = { realmId: env.QBO_SANDBOX_REALM_ID!, tokens };
    expect((await provider.companyName(conn)).length).toBeGreaterThan(0);
    expect((await provider.listAccounts(conn)).some((row) => row.type === 'Accounts Receivable')).toBe(true);
  }, 60_000);

  it('creates once per request id, updates with the SyncToken, refuses a stale one, and deletes', async () => {
    const accounts = await provider.listAccounts(conn);
    const bank = accounts.find((row) => row.type === 'Bank' && row.active)!;
    const expense = accounts.find((row) => row.type === 'Expense' && row.active)!;
    const ids: QboRefs = { account: (id) => id, customer: (id) => id, vendor: (id) => id, term: () => null, saleItem: () => '', taxItem: () => '', badDebtItem: () => '', link: () => ({ id: '', type: '' }), undepositedAccount: '', defaultBankAccount: bank.id, taxMode: 'item_liability', clearingItem: null, clearingAccount: null };
    const doc = (cents: bigint): SyncDoc => ({ kind: 'journal', localType: 'manual', localId: randomUUID(), date: new Date().toISOString().slice(0, 10), label: 'LEDGER-LIVE', memo: 'Ledger live sandbox test', voided: false, lines: [{ accountId: expense.id, debitCents: cents, creditCents: BigInt(0), customerId: null, vendorId: null, memo: null }, { accountId: bank.id, debitCents: BigInt(0), creditCents: cents, customerId: null, vendorId: null, memo: null }] });
    const rid = `ledger-live-${randomUUID()}`.slice(0, 50);
    const first = await provider.push(conn, { doc: doc(BigInt(123)), ids, existing: null, requestId: () => rid });
    const again = await provider.push(conn, { doc: doc(BigInt(123)), ids, existing: null, requestId: () => rid });
    expect(again.remoteId).toBe(first.remoteId);
    const updated = await provider.push(conn, { doc: doc(BigInt(456)), ids, existing: first, requestId: () => `${rid.slice(0, 44)}-upd` });
    expect(Number(updated.syncToken)).toBeGreaterThan(Number(first.syncToken));
    await expect(provider.push(conn, { doc: doc(BigInt(789)), ids, existing: first, requestId: () => `${rid.slice(0, 44)}-old` })).rejects.toMatchObject({ kind: 'stale' });
    const changes = await provider.fetchChanges(conn, new Date(Date.now() - 10 * 60_000).toISOString(), ['JournalEntry']);
    expect(changes.some((change) => change.remoteId === first.remoteId)).toBe(true);
    await provider.voidDoc(conn, 'manual', updated, () => `${rid.slice(0, 44)}-del`);
    expect(await provider.read(conn, 'JournalEntry', first.remoteId)).toBeNull();
    const today = new Date().toISOString().slice(0, 10);
    const tb = await provider.trialBalance(conn, `${today.slice(0, 7)}-01`, today, { fiscalYearStartMonth: 1 });
    expect(Array.isArray(tb.accounts)).toBe(true);
  }, 120_000);
});
