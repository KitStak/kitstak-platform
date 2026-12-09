/** Ledger tools without a database: conversions, and the tools against a fake endpoint. */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { addressOf, decimalText, dollarsText, LedgerApi, percentText } from '../src/ledger-api.js';
import { registerLedgerImportTools } from '../src/tools-ledger-import.js';
import { registerLedgerReadTools } from '../src/tools-ledger-read.js';
import { registerLedgerPartyTools, registerLedgerSetupTools } from '../src/tools-ledger-write.js';
import { createRunner, Refusal } from '../src/write-run.js';

const TOKEN = `ks_pat_${'a'.repeat(43)}`;
const DAY = '2026-12-01';

describe('conversions', () => {
  it('keeps money, quantities and percents exact', () => {
    for (const [cents, dollars] of [
      ['0', '0.00'],
      ['5', '0.05'],
      ['16238', '162.38'],
      ['-250', '-2.50'],
      ['90071992547409931', '900719925474099.31'],
    ] as const)
      assert.equal(dollarsText(cents), dollars);
    for (const [input, text] of [
      ['1.25', '1.25'],
      [100, '100'],
      ['$1,250.5', '1250.5'],
      ['-3', '-3'],
      ['-$3.10', '-3.10'],
    ] as const)
      assert.equal(decimalText(input, 'price'), text);
    for (const input of ['', 'abc', '1,5', '1.23456', '1e3', '--1', 0.1 + 0.2])
      assert.throws(() => decimalText(input, 'price'), Refusal, String(input));
    assert.equal(decimalText('1.234', 'quantity'), '1.234');
    assert.throws(() => decimalText('1.2345', 'quantity'), /3 decimals/);
    for (const [input, text] of [
      ['8.25%', '8.25'],
      [7, '7'],
      ['0', '0'],
    ] as const)
      assert.equal(percentText(input), text);
    for (const input of ['', '-1', '123', '8.25.1', 'x'])
      assert.throws(() => percentText(input), Refusal, input);
    assert.deepEqual(addressOf({ line1: '1 Main', state: 'AR', postal_code: '72201' }), {
      line1: '1 Main',
      region: 'AR',
      postalCode: '72201',
    });
    assert.equal(addressOf(null), null);
    assert.equal(addressOf(undefined), undefined);
  });
});

interface Sent {
  readonly action: string;
  readonly dry: boolean;
  readonly body: Record<string, unknown>;
}

const ACCOUNT = {
  id: 'ac-1',
  number: '4000',
  name: 'Kitting income',
  type: 'revenue',
  subtype: 'revenue',
  systemKey: null,
  parentNumber: null,
  description: null,
  version: 2,
};
const RATE = {
  id: 'tr-1',
  name: 'Pulaski',
  rateMillionths: 82500,
  accountLabel: '2200 Sales tax',
  agency: null,
  inUse: true,
  version: 3,
};
const ITEM = {
  id: 'it-1',
  code: 'KIT',
  name: 'Kitting',
  description: null,
  unitLabel: 'kit',
  defaultPrice: '1.2500',
  accountLabel: '4000 Kitting income',
  taxRateId: 'tr-1',
  taxRateName: 'Pulaski',
  version: 4,
};
const TERMS = {
  id: 'te-1',
  name: 'Net 30',
  kind: 'net_days',
  days: 30,
  dayOfMonth: null,
  isDefault: true,
  version: 5,
};
const ACME = {
  id: 'cu-1',
  code: 'ACME',
  name: 'Acme',
  status: 'Active',
  phone: null,
  billingContactName: null,
  billingEmails: ['ap@acme.example'],
  billingAddress: null,
  termsName: null,
  defaultTaxRateId: null,
  taxRateName: null,
  taxExempt: false,
  exemptionNote: null,
  remindersEnabled: true,
  notes: null,
  hasProfile: true,
  version: 6,
};
const EXEMPT = {
  ...ACME,
  id: 'cu-2',
  code: 'CITY',
  name: 'City Hall',
  taxExempt: true,
  hasProfile: false,
  version: 0,
};
const VENDOR = {
  id: 've-1',
  name: 'Box Supply',
  kinds: ['supplier'],
  ledgerKinds: ['supplier'],
  email: null,
  phone: null,
  address: null,
  notes: null,
  termsName: null,
  defaultAccountLabel: null,
  tracks1099: false,
  w9OnFile: false,
  version: 7,
};
const INVOICE = {
  id: 'in-1',
  kind: 'invoice',
  number: null,
  status: 'draft',
  issueDate: DAY,
  dueDate: '2026-12-31',
  termsName: 'Net 30',
  poNumber: 'PO-7',
  memo: null,
  subtotalCents: '12500',
  taxCents: '1031',
  totalCents: '13531',
  balanceCents: '13531',
  customer: { code: 'ACME', name: 'Acme' },
  lines: [
    {
      itemCode: 'KIT',
      description: 'Kitting',
      quantity: '100',
      unitPrice: '1.25',
      amountCents: '12500',
      taxRateName: 'Pulaski',
      taxCents: '1031',
      accountLabel: '4000 Kitting income',
    },
  ],
};
const IMPORT = {
  id: 'imp-1',
  stream: 'customers',
  status: 'checked',
  counts: { create: 2, update: 0 },
  headers: [
    { header: 'code', column: 'customer_code' },
    { header: 'x', column: null },
  ],
};
const READS: Record<string, unknown> = {
  'accounts.list': [ACCOUNT],
  'items.list': [ITEM],
  'tax_rates.list': [RATE],
  'terms.list': [TERMS],
  'customers.list': [ACME, EXEMPT],
  'vendors.list': [VENDOR],
  'invoices.list': {
    rows: [
      {
        id: 'in-1',
        kind: 'invoice',
        number: null,
        status: 'draft',
        customerName: 'Acme',
        issueDate: DAY,
        dueDate: null,
        daysPastDue: null,
        totalCents: '13531',
        balanceCents: '13531',
        overdue: false,
      },
    ],
    counts: { open: 0, drafts: 1 },
  },
  'invoices.get': INVOICE,
  'journal.list': [
    {
      number: 'JE-1',
      entryDate: DAY,
      sourceType: 'invoice',
      sourceLabel: 'INV-1',
      memo: null,
      totalCents: '13531',
      reversesNumber: null,
    },
  ],
  'journal.get': {
    number: 'JE-1',
    entryDate: DAY,
    sourceType: 'invoice',
    sourceLabel: 'INV-1',
    memo: null,
    totalCents: '13531',
    reversesNumber: null,
    lines: [
      {
        accountNumber: '1200',
        accountName: 'Receivable',
        debitCents: '13531',
        creditCents: '0',
        customerName: 'Acme',
        memo: null,
      },
    ],
  },
  'reports.trial_balance': {
    asOf: DAY,
    rows: [{ number: '1200', name: 'Receivable', type: 'asset', debitCents: '13531', creditCents: '0' }],
    totalDebitCents: '13531',
    totalCreditCents: '13531',
    balanced: true,
  },
  'imports.template': { stream: 'customers', columns: [] },
  'imports.rows': { rows: [], total: 0 },
};
const WRITES: Record<string, (body: Record<string, unknown>) => unknown> = {
  'accounts.update': () => ({ ...ACCOUNT, name: 'Kits' }),
  'items.update': () => ({ ...ITEM, defaultPrice: '1.5000' }),
  'tax_rates.update': () => ({ ...RATE, agency: 'State' }),
  'terms.update': () => ({ ...TERMS, days: 45 }),
  'customers.update_many': (body) =>
    (body.entries as unknown[]).map(() => ({ ...ACME, termsName: 'Net 30' })),
  'vendors.update': () => ({ ...VENDOR, phone: '555' }),
  'invoices.create_draft': () => INVOICE,
  'imports.check': () => IMPORT,
  'imports.commit': () => ({ create: 2, update: 0, unchanged: 0, error: 0, total: 2 }),
};

describe('Ledger tools', () => {
  let client: Client;
  let writes: Sent[];

  const fake: typeof fetch = async (input, init) => {
    const action = new URL(String(input)).pathname.split('/').pop()!;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), `Bearer ${TOKEN}`);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (action in READS) return new Response(JSON.stringify({ data: READS[action] }));
    const dry = headers.get('x-kitstak-dry-run') === '1';
    writes.push({ action, dry, body });
    return new Response(
      JSON.stringify({
        data: WRITES[action]?.(body) ?? { id: 'new' },
        ...(dry && { meta: { dryRun: true } }),
      }),
    );
  };

  async function call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { text: result.content[0]!.text, isError: result.isError === true };
  }
  /** What one dry run sent to Ledger. */
  async function dry(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    writes = [];
    const result = await call(name, args);
    assert.ok(!result.isError, result.text);
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.dry, true);
    return writes[0]!.body;
  }

  beforeEach(async () => {
    writes = [];
    const server = new McpServer({ name: 't', version: '0' });
    const api = new LedgerApi('https://ledger.test', TOKEN, fake);
    const run = createRunner();
    registerLedgerReadTools(server, api);
    registerLedgerSetupTools(server, api, run);
    registerLedgerPartyTools(server, api, run);
    registerLedgerImportTools(server, api, run);
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  afterEach(() => client.close());

  it('offers nothing that posts, sends, voids, deletes or pays, and every write of records takes a dry run', async () => {
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    assert.deepEqual(readOnly.sort(), [
      'ledger_get_invoice',
      'ledger_get_journal_entry',
      'ledger_get_setup',
      'ledger_import_columns',
      'ledger_import_rows',
      'ledger_list_customers',
      'ledger_list_invoices',
      'ledger_list_journal',
      'ledger_list_vendors',
      'ledger_trial_balance',
    ]);
    for (const tool of tools) {
      if (!readOnly.includes(tool.name))
        assert.ok(
          !/post|send|void|credit|reverse|delete|archive|pay|journal|close|role/.test(tool.name),
          tool.name,
        );
      if (!readOnly.includes(tool.name) && tool.name !== 'ledger_import_check')
        assert.ok('dry_run' in (tool.inputSchema.properties ?? {}), tool.name);
      assert.ok(!/[–—]/.test(`${tool.description}`), tool.name);
    }
  });

  it('reads in dollars', async () => {
    const setup = JSON.parse((await call('ledger_get_setup', {})).text);
    assert.deepEqual(setup.tax_rates, [
      { name: 'Pulaski', percent: 8.25, account: '2200 Sales tax', in_use: true },
    ]);
    assert.equal(
      JSON.parse((await call('ledger_list_customers', { search: 'city' })).text).customers[0]
        .set_up_in_ledger,
      false,
    );
    assert.equal(
      JSON.parse((await call('ledger_list_invoices', { show: 'drafts', customer: 'acme' })).text).invoices[0]
        .total,
      '135.31',
    );
    const invoice = JSON.parse((await call('ledger_get_invoice', { invoice: 'in-1' })).text);
    assert.equal(invoice.lines[0].tax, '10.31');
    assert.deepEqual(JSON.parse((await call('ledger_get_journal_entry', { entry: 'JE-1' })).text).lines, [
      { account: '1200 Receivable', debit: '135.31', customer: 'Acme' },
    ]);
    assert.equal(JSON.parse((await call('ledger_trial_balance', {})).text).total_debit, '135.31');
    for (const [name, args] of [
      ['ledger_list_vendors', {}],
      ['ledger_list_journal', { from: DAY }],
      ['ledger_import_columns', { stream: 'items' }],
      ['ledger_import_rows', { import_id: 'imp-1' }],
    ] as const)
      assert.equal((await call(name, args)).isError, false, name);
  });

  it('saves only after a dry run of the same change, once', async () => {
    const args = { customer: 'ACME', date: DAY, lines: [{ item: 'KIT', quantity: 100 }] };
    assert.match((await call('ledger_create_invoice_draft', { ...args, dry_run: false })).text, /dry run/);
    const look = JSON.parse((await call('ledger_create_invoice_draft', args)).text);
    assert.equal(look.saved, false);
    assert.equal(look.total, '135.31');
    assert.equal(look.draft_id, undefined);
    assert.equal(
      (
        await call('ledger_create_invoice_draft', {
          ...args,
          lines: [{ item: 'KIT', quantity: 101 }],
          dry_run: false,
        })
      ).isError,
      true,
    );
    assert.equal(
      JSON.parse((await call('ledger_create_invoice_draft', { ...args, dry_run: false })).text).draft_id,
      'in-1',
    );
    assert.equal((await call('ledger_create_invoice_draft', { ...args, dry_run: false })).isError, true);
    assert.deepEqual(
      writes.map((sent) => sent.dry),
      [true, false],
    );
  });

  it('turns names, prices and percents into what Ledger takes', async () => {
    assert.deepEqual(
      await dry('ledger_create_invoice_draft', {
        customer: 'acme',
        date: DAY,
        po_number: 'PO-7',
        lines: [
          { item: 'KIT', quantity: '100' },
          { description: 'Rush', quantity: 1, unit_price: '-5.50', account: '4000', tax_rate: 'Pulaski' },
        ],
      }),
      {
        customerId: 'cu-1',
        issueDate: DAY,
        poNumber: 'PO-7',
        lines: [
          { itemId: 'it-1', description: 'Kitting', quantity: '100', unitPrice: '1.2500', taxRateId: 'tr-1' },
          { description: 'Rush', quantity: '1', unitPrice: '-5.50', accountId: 'ac-1', taxRateId: 'tr-1' },
        ],
      },
    );
    // A tax exempt customer, and a line that says no tax.
    const exempt = (await dry('ledger_create_invoice_draft', {
      customer: 'CITY',
      date: DAY,
      lines: [{ item: 'KIT', quantity: 1 }],
    })) as { lines: { taxRateId: unknown }[] };
    assert.equal(exempt.lines[0]!.taxRateId, null);
    const none = (await dry('ledger_create_invoice_draft', {
      customer: 'ACME',
      date: DAY,
      lines: [{ item: 'KIT', quantity: 1, tax_rate: null }],
    })) as { lines: { taxRateId: unknown }[] };
    assert.equal(none.lines[0]!.taxRateId, null);

    assert.deepEqual(
      await dry('ledger_save_account', {
        number: '4100',
        name: 'Labels',
        type: 'revenue',
        subtype: 'revenue',
        parent: '4000',
      }),
      { number: '4100', name: 'Labels', type: 'revenue', subtype: 'revenue', parentId: 'ac-1' },
    );
    assert.deepEqual(
      await dry('ledger_save_account', { change: 'kitting income', name: 'Kits', parent: null }),
      { id: 'ac-1', version: 2, patch: { name: 'Kits', parentId: null } },
    );
    assert.deepEqual(await dry('ledger_save_item', { change: 'KIT', price: 1.5, tax_rate: null }), {
      id: 'it-1',
      version: 4,
      patch: { defaultPrice: '1.5', taxRateId: null },
    });
    assert.deepEqual(await dry('ledger_save_tax_rate', { name: 'County', percent: '1.5%' }), {
      name: 'County',
      ratePct: '1.5',
    });
    assert.deepEqual(await dry('ledger_save_terms', { change: 'Net 30', days: 45 }), {
      id: 'te-1',
      version: 5,
      patch: { days: 45 },
    });
    assert.deepEqual(await dry('ledger_add_customer', { code: 'BETA', name: 'Beta', terms: 'net 30' }), {
      code: 'BETA',
      name: 'Beta',
      billingEmails: [],
      taxExempt: false,
      remindersEnabled: true,
      termsId: 'te-1',
    });
    assert.deepEqual(
      await dry('ledger_update_customers', {
        customers: [
          { customer: 'CITY', invoice_emails: ['a@b.example'], address: { line1: '1 Main', state: 'AR' } },
        ],
      }),
      {
        entries: [
          {
            id: 'cu-2',
            version: 0,
            patch: { billingEmails: ['a@b.example'], billingAddress: { line1: '1 Main', region: 'AR' } },
          },
        ],
      },
    );
    assert.deepEqual(
      await dry('ledger_save_vendor', { name: 'Tape Co', kinds: ['supplier'], account: '4000' }),
      { name: 'Tape Co', kinds: ['supplier'], tracks1099: false, w9OnFile: false, defaultAccountId: 'ac-1' },
    );
    assert.deepEqual(await dry('ledger_save_vendor', { change: 'box supply', phone: '555' }), {
      id: 've-1',
      version: 7,
      patch: { phone: '555' },
    });
  });

  it('refuses before it sends', async () => {
    const refused: [string, Record<string, unknown>, RegExp][] = [
      ['ledger_save_account', { number: '1' }, /name, type, subtype/],
      ['ledger_save_account', { change: '4000', type: 'expense' }, /changed in Ledger/],
      ['ledger_save_item', { code: 'X', name: 'X' }, /account/],
      ['ledger_save_item', { change: 'KIT' }, /./],
      ['ledger_save_tax_rate', { name: 'X' }, /percent/],
      ['ledger_save_vendor', { change: 'Box Supply', kinds: ['other'] }, /changed in Ledger/],
      ['ledger_save_vendor', { name: 'T', kinds: ['temp_agency'] }, /./],
      ['ledger_update_customers', { customers: [{ customer: 'ACME' }] }, /./],
      [
        'ledger_update_customers',
        {
          customers: [
            { customer: 'ACME', notes: 'a' },
            { customer: 'acme', notes: 'b' },
          ],
        },
        /twice/,
      ],
      [
        'ledger_create_invoice_draft',
        { customer: 'Nope', date: DAY, lines: [{ quantity: 1 }] },
        /No customer "Nope"/,
      ],
      [
        'ledger_create_invoice_draft',
        { customer: 'ACME', date: DAY, lines: [{ description: 'x', quantity: 1 }] },
        /Line 1 needs a unit_price/,
      ],
      [
        'ledger_import_check',
        { stream: 'customers', headers: ['a', 'a'], rows: [['1', '2']] },
        /same header/,
      ],
      ['ledger_import_check', { stream: 'customers', headers: ['a'], rows: [['1', '2']] }, /more cells/],
    ];
    for (const [name, args, words] of refused) {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(result.text, words, name);
    }
    assert.deepEqual(writes, []);
  });

  it('checks a file, and saves it after a dry run', async () => {
    const checked = JSON.parse(
      (
        await call('ledger_import_check', {
          stream: 'customers',
          headers: ['code', 'x'],
          rows: [['A', 1], ['B']],
        })
      ).text,
    );
    assert.equal(checked.records_saved, 0);
    assert.deepEqual(checked.columns, { code: 'customer_code', x: null });
    assert.deepEqual(writes[0], {
      action: 'imports.check',
      dry: false,
      body: {
        stream: 'customers',
        headers: ['code', 'x'],
        rows: [
          ['A', '1'],
          ['B', ''],
        ],
      },
    });
    assert.equal((await call('ledger_import_save', { import_id: 'imp-1', dry_run: false })).isError, true);
    assert.equal(
      JSON.parse((await call('ledger_import_save', { import_id: 'imp-1' })).text).records_added,
      2,
    );
    assert.equal(
      JSON.parse((await call('ledger_import_save', { import_id: 'imp-1', dry_run: false })).text).saved,
      true,
    );
    assert.equal((await call('ledger_import_discard', { import_id: 'imp-1' })).isError, false);
    assert.match(
      (
        await call('ledger_import_check', {
          stream: 'customers',
          headers: ['code'],
          rows: Array.from({ length: 600 }, () => ['x'.repeat(2000)]),
        })
      ).text,
      /too large/,
    );
  });
});
