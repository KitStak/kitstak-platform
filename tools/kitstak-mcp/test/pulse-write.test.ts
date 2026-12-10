/** Pulse tools without a database: conversions, and the tools against a fake endpoint. */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PulseApi } from '../src/pulse-api.js';
import { basisPointsOf, centsNumber, codedOf, numberText } from '../src/pulse-values.js';
import { registerPulseEntryTools } from '../src/tools-pulse-entries.js';
import { partsOf, registerPulseImportTools } from '../src/tools-pulse-import.js';
import { registerPulseJobTools } from '../src/tools-pulse-jobs.js';
import { registerPulseReadTools } from '../src/tools-pulse-read.js';
import { registerPulseSetupTools } from '../src/tools-pulse-setup.js';
import { createRunner, Refusal } from '../src/write-run.js';

const TOKEN = `ks_pat_${'a'.repeat(43)}`;
const DAY = '2026-11-30';

describe('conversions', () => {
  it('keeps percents, hours and cents exact', () => {
    for (const [input, points] of [
      ['12.5', 1250],
      ['12.5%', 1250],
      [7.65, 765],
      ['0', 0],
      ['-3.25', -325],
      ['-0', 0],
      [100, 10_000],
    ] as const)
      assert.equal(basisPointsOf(input), points, String(input));
    for (const input of ['', 'abc', '1.234', '1,5', '12 %'])
      assert.throws(() => basisPointsOf(input), Refusal, input);
    assert.equal(numberText('1,250.5'), '1250.5');
    assert.equal(numberText(7.25), '7.25');
    for (const input of ['-1', '1,5', '1e3', '', 0.1 + 0.2])
      assert.throws(() => numberText(input), Refusal, String(input));
    assert.equal(centsNumber('$1,250.50'), 125050);
  });

  it('finds one by id, code or name, and refuses to guess', () => {
    const list = [
      { id: 'a', code: 'PACK', name: 'Packer' },
      { id: 'b', code: 'TEMP', name: 'Twin' },
      { id: 'c', code: 'TMP2', name: 'twin' },
      { id: 'd', code: 'OTHER', name: 'PACK' },
    ];
    assert.equal(codedOf('labor class', list, 'pack').id, 'a');
    assert.equal(codedOf('labor class', list, 'packer').id, 'a');
    assert.equal(codedOf('labor class', list, 'c').id, 'c');
    assert.throws(() => codedOf('labor class', list, 'Twin'), /Use its code: TEMP, TMP2/);
    assert.throws(() => codedOf('labor class', list, 'Nope'), /There is: PACK, TEMP, TMP2, OTHER/);
  });

  it('cuts a file into parts and numbers rows like a spreadsheet', () => {
    const parts = partsOf(Array.from({ length: 1_201 }, (_, index) => [String(index)]));
    assert.deepEqual(
      parts.map((part) => part.rows.length),
      [500, 500, 201],
    );
    assert.equal(parts[0]!.rows[0]!.n, 2);
    assert.equal(parts[2]!.rows.at(-1)!.n, 1_202);
    const wide = partsOf(Array.from({ length: 4 }, () => ['x'.repeat(200_000)]));
    assert.deepEqual(
      wide.map((part) => part.rows.length),
      [2, 2],
    );
  });
});

interface Sent {
  readonly action: string;
  readonly dry: boolean;
  readonly body: Record<string, unknown>;
}

const PLAN = {
  units: '100',
  revenueCents: 1000,
  laborHours: '5',
  laborCents: 500,
  materialCents: 0,
  otherCents: 0,
  version: 4,
  note: null,
  lines: [],
};
const JOB = {
  id: 'job-1',
  number: 'WG-1',
  name: 'Gloves',
  clientName: 'Acme',
  jobTypeName: 'Kits',
  siteName: 'Main',
  status: 'active',
  pricingModel: 'per_unit',
  unitLabel: 'kits',
  plannedUnits: '100',
  unitPrice: '2',
  fixedPriceCents: null,
  billRateCents: null,
  startDate: null,
  dueDate: null,
  completedDate: null,
  poNumber: null,
  description: null,
  pinnedNote: null,
  archivedAt: null,
  version: 7,
  quote: PLAN,
  budget: null,
};
const IMPORT = {
  id: 'imp-1',
  stream: 'clients',
  fileName: 'API token: x',
  status: 'uploading',
  headers: ['client_code', 'name', 'extra'],
  mapping: ['client_code', 'name', 'notes'],
  totalRows: 2,
  counts: { create: 2 },
  willCreate: [],
  missingLaborClasses: [],
  problems: [],
  undoUntil: null,
  undoLeft: 0,
};
const READS: Record<string, unknown> = {
  'jobs.get': JOB,
  'jobs.list': [JOB],
  'sites.list': [{ id: 'site-1', code: 'MAIN', name: 'Main', timezone: 'UTC', isDefault: true }],
  'clients.list': [{ id: 'cl-1', code: 'ACME', name: 'Acme', version: 2 }],
  'job_types.list': [{ id: 'jt-1', code: 'KITS', name: 'Kits' }],
  'labor_classes.list': [{ id: 'lc-1', code: 'PACK', name: 'Packer' }],
  'labor_rates.list': [
    {
      id: 'rate-1',
      laborClassId: 'lc-1',
      siteId: null,
      effectiveFrom: DAY,
      wageCents: 1800,
      loadedRateCents: 2100,
      billRateCents: null,
      version: 3,
    },
  ],
  'labor_rates.preview': { entries: 12, jobs: 2, closedEntries: 1, laborDeltaCents: -1250 },
  'items.list': [{ id: 'it-1', sku: 'BOX', name: 'Box', version: 5 }],
  'services.list': [{ id: 'sv-1', code: 'RELABEL', name: 'Relabel', version: 1 }],
  'production.list': {
    rows: [
      {
        id: 'e1',
        version: 1,
        workDate: DAY,
        jobNumber: 'WG-1',
        laborClassId: 'lc-1',
        hours: '8',
        laborCostCents: 12345,
        note: '',
      },
    ],
    truncated: false,
  },
  'costs.list': [{ id: 'c1', version: 1, costDate: DAY, amountCents: -250, category: 'freight' }],
  'production.day': { date: DAY },
  'imports.get': IMPORT,
  'imports.streams': [{ stream: 'clients' }],
  'imports.template': [{ key: 'client_code' }],
  'imports.rows': { rows: [], total: 0 },
};

describe('Pulse tools', () => {
  let client: Client;
  let writes: Sent[];
  let reads: Sent[];

  const fake: typeof fetch = async (input, init) => {
    const action = new URL(String(input)).pathname.split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (action in READS) {
      reads.push({ action, dry: false, body });
      return new Response(JSON.stringify({ data: READS[action] }));
    }
    const dry = (init?.headers as Record<string, string>)['x-kitstak-dry-run'] === '1';
    writes.push({ action, dry, body });
    return new Response(
      JSON.stringify({ data: replyFor(action, body), ...(dry && { meta: { dryRun: true } }) }),
    );
  };

  function replyFor(action: string, body: Record<string, unknown>): unknown {
    const entries = (body.entries as Record<string, unknown>[] | undefined)?.map((entry, index) => ({
      id: `new-${index}`,
      ...entry,
    }));
    if (action === 'production.save_many')
      return {
        entries: entries!.map((entry) => ({ ...entry, laborCostCents: 1000, baseRevenueCents: 2000 })),
        created: entries!.length,
        updated: 0,
      };
    if (entries) return entries;
    if (action.startsWith('imports.')) return { ...IMPORT, status: 'checked' };
    if (action === 'jobs.set_price')
      return {
        effectiveFrom: DAY,
        moved: false,
        job: {
          ...JOB,
          unitPrice: '3',
          prices: [{ effectiveFrom: DAY, unitPrice: '2.25', billRateCents: null, materialCostPerUnit: '0' }],
        },
      };
    if (action === 'jobs.save_plan') return { ...PLAN, ...(body.input as object) };
    if (action.startsWith('labor_rates.'))
      return {
        id: 'rate-2',
        laborClassId: 'lc-1',
        siteId: null,
        effectiveFrom: DAY,
        wageCents: 1900,
        payrollTaxBp: 765,
        benefitsBp: 100,
        otherBurdenBp: 0,
        overheadPerHourCents: 0,
        overtimeMultiplier: '1.50',
        loadedRateCents: 2200,
        billRateCents: null,
        version: 1,
      };
    return { ...JOB, id: 'x', code: 'X', sku: 'X', ...(body.patch as object | undefined) };
  }

  async function call(name: string, args: Record<string, unknown>) {
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
  }
  /** A dry run; the request body it sent. */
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
    reads = [];
    const server = new McpServer({ name: 't', version: '0' });
    const api = new PulseApi('https://pulse.test', TOKEN, fake);
    const run = createRunner();
    registerPulseReadTools(server, api);
    registerPulseSetupTools(server, api, run);
    registerPulseJobTools(server, api, run);
    registerPulseEntryTools(server, api, run);
    registerPulseImportTools(server, api, run);
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  afterEach(() => client.close());

  it('offers no delete or close, and every write of records takes a dry run', async () => {
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    assert.deepEqual(readOnly.sort(), [
      'pulse_get_day',
      'pulse_get_job',
      'pulse_get_setup',
      'pulse_import_columns',
      'pulse_import_rows',
      'pulse_list_clients',
      'pulse_list_entries',
      'pulse_list_items',
      'pulse_list_jobs',
    ]);
    for (const tool of tools) {
      assert.ok(!/delete|purge|close|reopen|member|role/.test(tool.name), tool.name);
      // Staging a file for the check is Pulse's own dry run.
      if (!readOnly.includes(tool.name) && tool.name !== 'pulse_import_check')
        assert.ok('dry_run' in (tool.inputSchema.properties ?? {}), tool.name);
      assert.ok(!/[–—]/.test(`${tool.description}`), tool.name);
    }
  });

  it('shows entries with what is needed to change them, in dollars', async () => {
    const list = JSON.parse((await call('pulse_list_entries', { kind: 'production', job: 'wg-1' })).text);
    assert.deepEqual(list.rows, [
      { id: 'e1', version: 1, date: DAY, job: 'WG-1', labor_class: 'PACK', hours: '8', laborCost: 123.45 },
    ]);
    assert.equal(JSON.parse((await call('pulse_list_entries', { kind: 'costs' })).text).rows[0].amount, -2.5);
    assert.equal((await call('pulse_list_entries', { kind: 'indirect', job: 'WG-1' })).isError, true);
    const setup = JSON.parse((await call('pulse_get_setup', {})).text);
    assert.deepEqual(setup.labor_classes[0].rates[0], {
      rate_id: 'rate-1',
      version: 3,
      from: DAY,
      wage: 18,
      loaded_rate: 21,
    });
    for (const [name, args] of [
      ['pulse_list_clients', {}],
      ['pulse_list_items', { client: 'acme' }],
      ['pulse_list_jobs', { client: 'ACME' }],
      ['pulse_get_job', { job: 'WG-1' }],
      ['pulse_get_day', { date: DAY }],
    ] as const) {
      assert.equal((await call(name, args)).isError, false, name);
    }
  });

  it('saves only after a dry run of the same change, once', async () => {
    const args = { entries: [{ date: DAY, category: 'freight', amount: '50.25', job: 'WG-1' }] };
    assert.match((await call('pulse_save_costs', { ...args, dry_run: false })).text, /dry run/);
    const look = JSON.parse((await call('pulse_save_costs', args)).text);
    assert.deepEqual(look, { dry_run: true, saved: false, count: 1, total_amount: 50.25 });
    assert.equal(
      (await call('pulse_save_costs', { entries: [{ ...args.entries[0], amount: '51' }], dry_run: false }))
        .isError,
      true,
    );
    const saved = JSON.parse((await call('pulse_save_costs', { ...args, dry_run: false })).text);
    assert.deepEqual(saved.ids, ['new-0']);
    assert.equal((await call('pulse_save_costs', { ...args, dry_run: false })).isError, true);
    assert.deepEqual(
      writes.map((sent) => sent.dry),
      [true, false],
    );
    assert.deepEqual(writes[1]!.body, {
      entries: [{ jobId: 'job-1', costDate: DAY, category: 'freight', amountCents: 5025 }],
    });
  });

  it('turns codes, hours and money into what Pulse takes', async () => {
    assert.deepEqual(
      await dry('pulse_save_production', {
        lines: [
          { job: 'wg-1', date: DAY, labor_class: 'Packer', units_good: '1,200', hours: 7.5, people: 4 },
          { job: 'WG-1', date: DAY, shift: 'night', hours: '1' },
        ],
      }),
      {
        entries: [
          {
            jobId: 'job-1',
            workDate: DAY,
            laborClassId: 'lc-1',
            unitsGood: '1200',
            headcount: '4',
            hours: '7.5',
          },
          { jobId: 'job-1', workDate: DAY, shift: 'night', hours: '1' },
        ],
      },
    );
    // The job is read once, however many lines name it.
    assert.equal(reads.filter((sent) => sent.action === 'jobs.get').length, 1);
    assert.deepEqual(
      await dry('pulse_save_indirect', {
        entries: [{ date: DAY, reason: 'meeting', hours: 2, site: 'main' }],
      }),
      { entries: [{ workDate: DAY, reason: 'meeting', hours: '2', siteId: 'site-1' }] },
    );
    assert.deepEqual(
      await dry('pulse_save_paid_hours', {
        entries: [{ date: DAY, labor_class: 'PACK', hours: 10, paid: '180' }],
      }),
      { entries: [{ workDate: DAY, laborClassId: 'lc-1', paidHours: '10', paidCents: 18000 }] },
    );
    assert.deepEqual(
      await dry('pulse_save_materials', {
        entries: [{ job: 'WG-1', date: DAY, sku: 'BOX', used: 3, unit_cost: 0.5 }],
      }),
      { entries: [{ jobId: 'job-1', usageDate: DAY, itemSku: 'BOX', quantityUsed: '3', unitCost: '0.5' }] },
    );
    assert.deepEqual(
      await dry('pulse_save_revenue', {
        entries: [{ client: 'acme', date: DAY, kind: 'fee', quantity: 2, unit_price: '1.5' }],
      }),
      { entries: [{ clientId: 'cl-1', revenueDate: DAY, kind: 'fee', quantity: '2', unitPrice: '1.5' }] },
    );
    assert.deepEqual(
      await dry('pulse_save_services', {
        entries: [{ service: 'relabel', job: 'WG-1', date: DAY, quantity: 5, amount: 10 }],
      }),
      {
        entries: [{ vasServiceId: 'sv-1', jobId: 'job-1', workDate: DAY, quantity: '5', amountCents: 1000 }],
      },
    );
    assert.deepEqual(
      await dry('pulse_save_costs', {
        entries: [
          {
            id: 'c1',
            version: 2,
            job: null,
            client: 'ACME',
            site: null,
            date: DAY,
            category: 'rent',
            amount: 9,
          },
        ],
      }),
      {
        entries: [
          {
            id: 'c1',
            version: 2,
            jobId: null,
            clientId: 'cl-1',
            siteId: null,
            costDate: DAY,
            category: 'rent',
            amountCents: 900,
          },
        ],
      },
    );
    assert.deepEqual(
      await dry('pulse_create_job', {
        name: 'New',
        client: 'ACME',
        job_type: 'Kits',
        planned_units: 10,
        unit_price: '2.5',
        quote: { revenue: 25, labor_hours: 1 },
      }),
      {
        name: 'New',
        clientId: 'cl-1',
        jobTypeId: 'jt-1',
        plannedUnits: '10',
        unitPrice: '2.5',
        quote: { revenueCents: 2500, laborHours: '1' },
      },
    );
    assert.deepEqual(await dry('pulse_update_job', { job: 'WG-1', due_date: null, target_margin: '20' }), {
      jobId: 'job-1',
      version: 7,
      patch: { dueDate: null, targetMarginBp: 2000 },
    });
    assert.deepEqual(await dry('pulse_set_job_status', { job: 'WG-1', status: 'on_hold' }), {
      jobId: 'job-1',
      status: 'on_hold',
      version: 7,
    });
    assert.deepEqual(await dry('pulse_set_job_price', { job: 'WG-1', from: DAY, unit_price: 2.25 }), {
      jobId: 'job-1',
      effectiveFrom: DAY,
      unitPrice: '2.25',
    });
    assert.deepEqual(
      await dry('pulse_save_job_plan', { job: 'WG-1', plan: 'quote', totals: { labor_cost: 5 } }),
      { jobId: 'job-1', plan: 'quote', input: { laborCents: 500, version: 4 } },
    );
    assert.deepEqual(
      await dry('pulse_save_job_plan', { job: 'WG-1', plan: 'budget', totals: { units: 1 } }),
      { jobId: 'job-1', plan: 'budget', input: { units: '1' } },
    );
    assert.deepEqual(await dry('pulse_archive_job', { job: 'WG-1' }), { jobId: 'job-1', archived: true });
    assert.deepEqual(await dry('pulse_add_note', { client: 'Acme', text: 'Hi' }), {
      clientId: 'cl-1',
      body: 'Hi',
    });
    assert.deepEqual(await dry('pulse_save_client', { change: 'acme', phone: '1' }), {
      clientId: 'cl-1',
      version: 2,
      patch: { phone: '1' },
    });
    assert.deepEqual(await dry('pulse_save_site', { name: 'Two', time_zone: 'UTC' }), {
      name: 'Two',
      timezone: 'UTC',
    });
    assert.deepEqual(await dry('pulse_save_job_type', { change: 'KITS', unit: 'kit', archived: true }), {
      jobTypeId: 'jt-1',
      patch: { unitLabel: 'kit', archived: true },
    });
    assert.deepEqual(await dry('pulse_save_labor_class', { name: 'Lead' }), { name: 'Lead' });
    assert.deepEqual(await dry('pulse_save_item', { change: 'box', unit_cost: '0.75' }), {
      itemId: 'it-1',
      version: 5,
      patch: { unitCost: '0.75' },
    });
    assert.deepEqual(await dry('pulse_save_service', { change: 'RELABEL', price: null }), {
      serviceId: 'sv-1',
      version: 1,
      patch: { defaultPrice: null },
    });
  });

  it('adds up only what belongs together', async () => {
    const revenue = JSON.parse(
      (
        await call('pulse_save_revenue', {
          entries: [
            { client: 'ACME', date: DAY, kind: 'invoice', amount: 1000 },
            { client: 'ACME', date: DAY, kind: 'fee', amount: 50 },
          ],
        })
      ).text,
    );
    assert.deepEqual([revenue.revenue_total, revenue.invoiced_total], [50, 1000]);
    // A cost that is hidden or not known yet is not zero.
    assert.equal(
      JSON.parse(
        (await call('pulse_save_materials', { entries: [{ job: 'WG-1', date: DAY, sku: 'BOX', used: 1 }] }))
          .text,
      ).total_amount,
      null,
    );
  });

  it('says what a rate does to hours already logged, in the dry run', async () => {
    writes = [];
    const look = JSON.parse(
      (await call('pulse_save_labor_rate', { labor_class: 'PACK', from: DAY, wage: 19, payroll_tax: '7.65' }))
        .text,
    );
    assert.deepEqual(writes[0]!.body, {
      laborClassId: 'lc-1',
      effectiveFrom: DAY,
      wageCents: 1900,
      payrollTaxBp: 765,
    });
    assert.deepEqual([look.entries_that_change, look.jobs, look.labor_cost_change], [12, 2, -12.5]);
    // The preview is of the rate as saved, with the parts the change did not name.
    assert.deepEqual(reads.find((sent) => sent.action === 'labor_rates.preview')!.body, {
      laborClassId: 'lc-1',
      siteId: null,
      effectiveFrom: DAY,
      wageCents: 1900,
      payrollTaxBp: 765,
      benefitsBp: 100,
      otherBurdenBp: 0,
      overheadPerHourCents: 0,
      overtimeMultiplier: '1.50',
    });
    assert.deepEqual(
      await dry('pulse_save_labor_rate', { labor_class: 'PACK', rate_id: 'rate-1', wage: 20 }),
      { rateId: 'rate-1', version: 3, patch: { wageCents: 2000 } },
    );
    assert.match(
      (await call('pulse_save_labor_rate', { labor_class: 'PACK', rate_id: 'nope', wage: 20 })).text,
      /no rate with that id/,
    );
    assert.match((await call('pulse_save_labor_rate', { labor_class: 'PACK', wage: 20 })).text, /first day/);
  });

  it('refuses what cannot be right before anything is sent', async () => {
    const bad: [string, Record<string, unknown>, RegExp][] = [
      [
        'pulse_save_costs',
        { entries: [{ id: 'c1', job: 'WG-1', date: DAY, category: 'freight', amount: 1 }] },
        /version of each entry/,
      ],
      [
        'pulse_save_costs',
        { entries: [{ id: 'c1', version: 1, date: DAY, category: 'freight', amount: 1 }] },
        /job, client, site/,
      ],
      [
        'pulse_save_costs',
        {
          entries: [
            { id: 'c1', version: 1, job: null, client: 'ACME', date: DAY, category: 'freight', amount: 1 },
          ],
        },
        /also give site/,
      ],
      [
        'pulse_save_revenue',
        { entries: [{ id: 'r1', version: 1, client: 'ACME', date: DAY, kind: 'fee', amount: 1 }] },
        /also give job/,
      ],
      [
        'pulse_save_services',
        { entries: [{ id: 's1', version: 1, service: 'RELABEL', job: 'WG-1', date: DAY, quantity: 1 }] },
        /hours, material_cost/,
      ],
      ['pulse_list_entries', { kind: 'materials', client: 'ACME' }, /cannot be listed by client/],
      ['pulse_list_entries', { kind: 'revenue', site: 'MAIN' }, /cannot be listed by site/],
      [
        'pulse_save_costs',
        { entries: [{ version: 1, date: DAY, category: 'freight', amount: 1 }] },
        /id of the entry/,
      ],
      ['pulse_save_costs', { entries: [{ date: DAY, category: 'freight', amount: '1,5' }] }, /dollars/],
      ['pulse_save_production', { lines: [{ job: 'WG-1', date: DAY, hours: '-1' }] }, /0 or more/],
      ['pulse_save_client', { change: 'ACME' }, /at least one thing/],
      ['pulse_save_client', { phone: '1' }, /name of the new one/],
      ['pulse_save_client', { change: 'Nobody', phone: '1' }, /No client "Nobody"/],
      ['pulse_save_site', { name: 'Two' }, /time zone/],
      ['pulse_save_site', { change: 'MAIN', time_zone: 'UTC' }, /changed in Pulse/],
      ['pulse_save_item', { name: 'Box' }, /SKU/],
      ['pulse_update_job', { job: 'WG-1' }, /at least one thing/],
      ['pulse_set_job_price', { job: 'WG-1' }, /at least one thing/],
      ['pulse_add_note', { text: 'x' }, /a job or a client/],
      ['pulse_import_check', { stream: 'clients', headers: ['a'] }, /stream, headers and rows/],
      ['pulse_import_check', { stream: 'clients', headers: ['a', 'a'], rows: [['1', '2']] }, /same header/],
      ['pulse_import_check', { stream: 'clients', headers: ['a'], rows: [['1', '2']] }, /more cells/],
    ];
    for (const [name, args, message] of bad) {
      const result = await call(name, args);
      assert.equal(result.isError, true, name);
      assert.match(result.text, message);
    }
    assert.deepEqual(writes, []);
  });

  it('takes a file that was not sent whole off the import page', async () => {
    const sent: string[] = [];
    const api = new PulseApi('https://pulse.test', TOKEN, async (input) => {
      const action = new URL(String(input)).pathname.split('/').pop()!;
      sent.push(action);
      if (action === 'imports.add_rows')
        return new Response(JSON.stringify({ error: { message: 'Too many requests.' } }), { status: 429 });
      return new Response(JSON.stringify({ data: IMPORT }));
    });
    const server = new McpServer({ name: 't', version: '0' });
    registerPulseImportTools(server, api, createRunner());
    const [a, b] = InMemoryTransport.createLinkedPair();
    const other = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), other.connect(b)]);
    const result = (await other.callTool({
      name: 'pulse_import_check',
      arguments: { stream: 'clients', headers: ['a'], rows: [['1']] },
    })) as { content: { text: string }[]; isError?: boolean };
    await other.close();
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /Too many requests[\s\S]*taken off the import page/);
    assert.deepEqual(sent, ['imports.create', 'imports.add_rows', 'imports.discard']);
  });

  it('puts a file on the import page, checks it, and saves it after a dry run', async () => {
    const check = JSON.parse(
      (
        await call('pulse_import_check', {
          stream: 'clients',
          name: 'x',
          headers: ['client_code', 'name', 'extra'],
          rows: [
            ['A', 'Alpha', null],
            ['B', 2, true],
          ],
          mapping: { extra: null },
          create_missing: true,
        })
      ).text,
    );
    assert.equal(check.records_saved, 0);
    assert.deepEqual(
      writes.map((sent) => [sent.action, sent.dry]),
      [
        ['imports.create', false],
        ['imports.add_rows', false],
        ['imports.check', false],
      ],
    );
    assert.deepEqual(writes[1]!.body, {
      batchId: 'imp-1',
      rows: [
        { n: 2, cells: ['A', 'Alpha', ''] },
        { n: 3, cells: ['B', '2', 'true'] },
      ],
      done: true,
    });
    assert.deepEqual(writes[2]!.body, {
      batchId: 'imp-1',
      mapping: ['client_code', 'name', null],
      options: { createMissing: true },
    });
    assert.match(
      (await call('pulse_import_check', { import_id: 'imp-1', mapping: { nope: null } })).text,
      /no column "nope"/,
    );
    writes = [];
    assert.match((await call('pulse_import_save', { import_id: 'imp-1', dry_run: false })).text, /dry run/);
    assert.equal((await call('pulse_import_save', { import_id: 'imp-1' })).isError, false);
    assert.equal((await call('pulse_import_save', { import_id: 'imp-1', dry_run: false })).isError, false);
    assert.deepEqual(
      writes.map((sent) => [sent.action, sent.dry]),
      [
        ['imports.commit', true],
        ['imports.commit', false],
      ],
    );
    assert.deepEqual(await dry('pulse_import_undo', { import_id: 'imp-1' }), { batchId: 'imp-1' });
    assert.deepEqual(await dry('pulse_import_discard', { import_id: 'imp-1' }), { batchId: 'imp-1' });
    for (const [name, args] of [
      ['pulse_import_columns', {}],
      ['pulse_import_columns', { stream: 'clients' }],
      ['pulse_import_rows', { import_id: 'imp-1' }],
    ] as const)
      assert.equal((await call(name, args)).isError, false, name);
  });
});
