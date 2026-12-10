/**
 * Setup records whose number or name QuickBooks already has (docs/ledger/SPEC.md 8.2, 8.5), on the
 * database through the real provider and the company in memory:
 *   - the wizard matches the same account (number, name and type) and stops on anything else with
 *     the fix in plain words, never matching an account of another type;
 *   - the worker matches a vendor of the same name, and parks at once a customer whose name another
 *     kind holds there, because trying again cannot help.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { createVendor } from '@/server/domain/vendors';
import { createBill } from '@/server/domain/bills';
import { approveBill } from '@/server/domain/bill-approval';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { isDomainError } from '@/server/errors';
import { setProviderOverride } from '@/server/sync/registry';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { QboSandbox } from '@/test/qbo-sandbox';
import type { DomainContext } from './_shared';
import { finishConnect, startConnect } from './sync-connection';
import { mappingWizard, saveMapping, type MappingInput } from './sync-mapping';
import { runSyncWorker } from './sync-worker';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const M = addMonths(todayInZone('UTC').slice(0, 7), -1);
const ROLES = ['ar', 'ap', 'undeposited', 'customer_credit'];
/** Created by Ledger in this test: 1000, 4100 and 6000 clash there, 4000 and 5200 do not. */
const CREATE = ['1000', '4100', '6000', '4000', '5200'];

describe.skipIf(!ready)('QuickBooks already has the number or name', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let bk: DomainContext;
  let approver: DomainContext;
  let sandbox: QboSandbox;
  let customer = '';
  let vendor = '';
  const seeded: Record<string, string> = {};

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    sandbox = new QboSandbox();
    // What an earlier connection left in the company.
    seeded.checking = sandbox.seedAccount('Checking 4d6e4a', 'Bank', 'Checking', '1000');
    seeded.storage = sandbox.seedAccount('Storage', 'Expense', 'OtherMiscellaneousServiceCost', '4100');
    seeded.rent = sandbox.seedAccount('Rent', 'Expense', 'OtherMiscellaneousServiceCost', '6000');
    seeded.vendor = sandbox.seedParty('Vendor', 'Ridgeway Packaging');
    seeded.taken = sandbox.seedParty('Vendor', 'Clash Roasters');
    setProviderOverride(sandbox.provider());
    org = await createTestOrg('sync-clash');
    owner = await org.member('owner', 'Clash Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    bk = await org.member('member', 'Clash bookkeeper');
    approver = await org.member('member', 'Clash approver');
    await org.query(
      'insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3), ($1, $4, $5)',
      [org.orgId, bk.userId, 'bookkeeper', approver.userId, 'approver'],
    );
    const profile = {
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    };
    customer = await createCustomer(owner, {
      ...profile,
      code: 'CLASH',
      name: 'Clash Roasters',
      billingEmails: ['ap@clash.example'],
    });
    const [packaging] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    );
    vendor = await createVendor(owner, {
      name: 'Ridgeway Packaging',
      kinds: ['supplier'],
      email: 'ar@ridgeway.example',
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: packaging!.id,
      tracks1099: false,
      w9OnFile: false,
    });
    const started = await startConnect(owner);
    await finishConnect(owner, {
      code: 'good-code',
      realmId: sandbox.realmId,
      state: new URL(started.url).searchParams.get('state')!,
      nonce: started.nonce,
    });
  }, 240_000);

  afterAll(async () => {
    setProviderOverride(null);
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('matches the same account, and stops the save with the fix for a number held by another name or type', async () => {
    const wizard = await mappingWizard(owner);
    const byNumber = new Map(wizard.accounts.map((row) => [row.number, row]));
    // The wizard offers the account QuickBooks has with the number.
    expect(byNumber.get('1000')!.suggestion).toEqual({
      kind: 'match',
      remoteId: seeded.checking,
      by: 'number',
    });
    const choose = (pick: (number: string) => string | null): MappingInput['accounts'] =>
      wizard.accounts.map((row) => ({
        id: row.id,
        choice:
          pick(row.number) ??
          (ROLES.includes(row.systemKey ?? '') && row.suggestion.kind === 'match'
            ? row.suggestion.remoteId
            : CREATE.includes(row.number)
              ? 'create'
              : 'skip'),
      }));
    const input = (accounts: MappingInput['accounts']): MappingInput => ({
      accounts,
      terms: [],
      parties: wizard.parties.map((row) => ({ kind: row.kind, id: row.id, choice: 'create' })),
      openings: [],
      startDate: `${M}-01`,
      taxMode: 'item_liability',
    });

    let refused: { code: string; message: string } | null = null;
    try {
      await saveMapping(owner, input(choose(() => null)));
    } catch (error) {
      if (!isDomainError(error)) throw error;
      refused = { code: error.code, message: error.message };
    }
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.message).toContain(
      "QuickBooks already has account 1000 named Checking 4d6e4a. Map Ledger's Checking to it in Settings, Accounting, or change the number in QuickBooks.",
    );
    expect(refused?.message).toContain(
      'QuickBooks already has account 4100 named Storage, and it is an Expense account, not an Income account.',
    );
    expect(refused?.message).not.toContain('6000');
    expect(
      (
        await org.query<{ n: number }>(
          'select count(*)::int as n from ledger.sync_objects where org_id = $1',
          [org.orgId],
        )
      )[0]!.n,
    ).toBe(0);

    // Mapped by hand as the message says, the storage account left for later: it saves.
    await saveMapping(
      owner,
      input(choose((number) => (number === '1000' ? seeded.checking! : number === '4100' ? 'skip' : null))),
    );
    const remoteOf = async (number: string) =>
      (
        await org.query<{ remote_id: string }>(
          `select o.remote_id from ledger.sync_objects o join ledger.accounts a on a.id = o.local_id and a.org_id = o.org_id where o.org_id = $1 and o.local_type = 'account' and a.number = $2`,
          [org.orgId, number],
        )
      )[0]?.remote_id ?? null;
    expect(await remoteOf('1000')).toBe(seeded.checking);
    // The same account (number, name and type) is matched, not made twice.
    expect(await remoteOf('6000')).toBe(seeded.rent);
    expect(sandbox.rows('Account').filter((row) => row.AcctNum === '6000')).toHaveLength(1);
    expect(await remoteOf('4100')).toBeNull();
    expect(await remoteOf('4000')).toBeTruthy();
  }, 120_000);

  it('matches a vendor of the same name, and parks at once a customer whose name a vendor holds there', async () => {
    const invoice = await createInvoiceDraft(bk, 'invoice', {
      customerId: customer,
      issueDate: `${M}-03`,
      termsId: null,
      dueDate: null,
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description: 'Kitting',
          quantity: '1',
          unitPrice: '100.00',
          accountId: (
            await org.query<{ id: string }>(
              `select id from ledger.accounts where org_id = $1 and number = '4000'`,
              [org.orgId],
            )
          )[0]!.id,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    await sendInvoice(bk, invoice, { email: false });
    const [packaging] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    );
    const bill = await createBill(
      bk,
      {
        kind: 'bill',
        vendorId: vendor,
        vendorRef: 'R-1',
        billDate: `${M}-04`,
        dueDate: null,
        termsId: null,
        memo: null,
        lines: [
          {
            description: 'Boxes',
            accountId: packaging!.id,
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(4000),
          },
        ],
      },
      { submit: { approverId: approver.userId } },
    );
    await approveBill(approver, bill.id);

    const result = await runSyncWorker(owner, { limit: 50 });
    expect(result).toMatchObject({ parked: 1, failed: 0 });
    const [vendorObject] = await org.query<{ remote_id: string }>(
      `select remote_id from ledger.sync_objects where org_id = $1 and local_type = 'vendor' and local_id = $2`,
      [org.orgId, vendor],
    );
    expect(vendorObject!.remote_id).toBe(seeded.vendor);
    expect(sandbox.rows('Vendor').filter((row) => row.DisplayName === 'Ridgeway Packaging')).toHaveLength(1);
    const [billObject] = await org.query<{ status: string; remote_id: string }>(
      `select status, remote_id from ledger.sync_objects where org_id = $1 and local_type = 'bill' and local_id = $2`,
      [org.orgId, bill.id],
    );
    expect(billObject!.status).toBe('synced');
    expect(
      (sandbox.rows('Bill').find((row) => row.Id === billObject!.remote_id)!.VendorRef as { value: string })
        .value,
    ).toBe(seeded.vendor);

    const [row] = await org.query<{ attempts: number; parked_at: string | null; last_error: string }>(
      'select attempts, parked_at, last_error from ledger.sync_queue where org_id = $1 and local_id = $2',
      [org.orgId, invoice],
    );
    expect(row!.attempts).toBe(1);
    expect(row!.parked_at).not.toBeNull();
    expect(row!.last_error).toBe(
      'QuickBooks already uses the name Clash Roasters for another customer, vendor or employee, so it cannot add this customer. Match Clash Roasters in Settings, Accounting, or rename one of them in QuickBooks, then send it again.',
    );
    expect(sandbox.rows('Customer')).toHaveLength(0);
  }, 120_000);
});
