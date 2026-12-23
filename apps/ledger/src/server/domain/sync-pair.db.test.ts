/**
 * DB-05: when the sync makes a customer, terms or an item in QuickBooks, the mapping and the id the rest of
 * KitStak reads are saved together. If the second write fails, the first is gone too, and the next run
 * saves both without a second record in QuickBooks. On the database, with the company in memory.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { createItem } from '@/server/domain/items';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { setProviderOverride } from '@/server/sync/registry';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { QboSandbox } from '@/test/qbo-sandbox';
import type { DomainContext } from './_shared';
import { finishConnect, startConnect } from './sync-connection';
import { mappingWizard, saveMapping } from './sync-mapping';
import { runSyncWorker } from './sync-worker';

/** The kind whose second write fails, once per run while set. */
const fault = vi.hoisted(() => ({ kind: null as string | null }));
vi.mock('./sync-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sync-core')>();
  return {
    ...actual,
    writeExternalRef: (async (ex, ctx, kind, localId, remoteId) => {
      if (fault.kind === kind) throw new Error(`injected ${kind} failure`);
      return actual.writeExternalRef(ex, ctx, kind, localId, remoteId);
    }) as typeof actual.writeExternalRef,
  };
});

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const M = addMonths(todayInZone('UTC').slice(0, 7), -1);
const ROLES = ['ar', 'ap', 'undeposited', 'customer_credit'];

describe.skipIf(!ready)('a QuickBooks id and its mapping are saved together (DB-05)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let sandbox: QboSandbox;
  const ids = { customer: '', term: '', item: '' };

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    sandbox = new QboSandbox();
    setProviderOverride(sandbox.provider());
    org = await createTestOrg('sync-pair');
    owner = await org.member('owner', 'Pair Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    const one = async (query: string) => (await org.query<{ id: string }>(query, [org.orgId]))[0]!.id;
    const income = await one(`select id from ledger.accounts where org_id = $1 and number = '4000'`);
    ids.term = await one(`select id from ledger.terms where org_id = $1 and active and days = 30 limit 1`);
    ids.item = await createItem(owner, {
      code: 'KIT',
      name: 'Kitting',
      description: null,
      unitLabel: null,
      defaultPrice: null,
      accountId: income,
      taxRateId: null,
    });
    ids.customer = await createCustomer(owner, {
      code: 'PAIR',
      name: 'Pair Roasters',
      billingEmails: ['ap@pair.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    });
    const started = await startConnect(owner);
    await finishConnect(owner, {
      code: 'good-code',
      realmId: sandbox.realmId,
      state: new URL(started.url).searchParams.get('state')!,
      nonce: started.nonce,
    });
    const wizard = await mappingWizard(owner);
    await saveMapping(owner, {
      accounts: wizard.accounts.map((row) => ({
        id: row.id,
        choice:
          ROLES.includes(row.systemKey ?? '') && row.suggestion.kind === 'match'
            ? row.suggestion.remoteId
            : row.number === '4000'
              ? 'create'
              : 'skip',
      })),
      terms: [],
      parties: wizard.parties.map((row) => ({ kind: row.kind, id: row.id, choice: 'create' })),
      openings: [],
      startDate: `${M}-01`,
      taxMode: 'item_liability',
    });
    const invoice = await createInvoiceDraft(owner, 'invoice', {
      customerId: ids.customer,
      issueDate: `${M}-03`,
      termsId: ids.term,
      dueDate: null,
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: ids.item,
          description: 'Kitting',
          quantity: '1',
          unitPrice: '100.00',
          accountId: income,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    await sendInvoice(owner, invoice, { email: false });
  }, 240_000);

  afterAll(async () => {
    setProviderOverride(null);
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  const run = async () => {
    await org.query(
      'update ledger.sync_queue set next_try_at = now(), claimed_until = null, parked_at = null where org_id = $1',
      [org.orgId],
    );
    return runSyncWorker(owner, { limit: 10 });
  };
  /** The two halves of the pair: the mapping, and the id on the record itself. */
  const pair = async (kind: 'customer' | 'term' | 'item') => {
    const [mapping] = await org.query<{ id: string }>(
      'select remote_id as id from ledger.sync_objects where org_id = $1 and local_type = $2 and local_id = $3',
      [org.orgId, kind, ids[kind]],
    );
    const [table, key] = {
      customer: ['customer_profiles', 'customer_id'],
      term: ['terms', 'id'],
      item: ['items', 'id'],
    }[kind];
    const [record] = await org.query<{ id: string | null }>(
      `select external_refs ->> 'qbo_${kind}_id' as id from ledger.${table} where org_id = $1 and ${key} = $2`,
      [org.orgId, ids[kind]],
    );
    return [mapping?.id ?? null, record?.id ?? null];
  };

  it('saves neither half when one fails, and both on the next run with one record there', async () => {
    // The worker makes the customer, then the terms, then the item, so each run gets one step further.
    for (const kind of ['customer', 'term', 'item'] as const) {
      fault.kind = kind;
      expect(await run()).toMatchObject({ pushed: 0 });
      expect(await pair(kind), kind).toEqual([null, null]);
    }
    fault.kind = null;
    expect(await run()).toMatchObject({ pushed: 1, failed: 0, parked: 0 });
    for (const [kind, remote] of [
      ['customer', 'Customer'],
      ['term', 'Term'],
      ['item', 'Item'],
    ] as const) {
      const [mapped, onRecord] = await pair(kind);
      expect(mapped, kind).toBeTruthy();
      expect(onRecord, kind).toBe(mapped);
      expect(sandbox.rows(remote).filter((row) => row.Id === mapped)).toHaveLength(1);
      if (kind === 'customer') expect(sandbox.rows(remote)).toHaveLength(1);
    }
  }, 120_000);
});
