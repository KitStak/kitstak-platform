/** Projects and program write tools without a database: conversions, and the tools against a fake endpoint. */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ProjectsApi } from '../src/projects-api.js';
import { centsOf, idOf, paragraphs, personOf, priceOf, qtyOf } from '../src/projects-values.js';
import { registerProgramsWriteTools } from '../src/tools-programs-write.js';
import { registerProjectsWriteTools } from '../src/tools-projects-write.js';
import { createRunner, Refusal } from '../src/write-run.js';

const TOKEN = `ks_pat_${'a'.repeat(43)}`;
const ID = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;

describe('conversions', () => {
  it('turns dollars into exact cents', () => {
    for (const [input, cents] of [
      ['1250.50', '125050'],
      ['$1,250.5', '125050'],
      ['0.07', '7'],
      [19.99, '1999'],
      ['-25', '-2500'],
      ['0', '0'],
      ['-0.00', '0'],
      ['1000000', '100000000'],
    ] as const) {
      assert.equal(centsOf(input), cents, String(input));
    }
    for (const input of ['1,5', '1.234,56', '1.999', '', ' ', '$', '1e3', 'abc', Number.NaN, 0.1 + 0.2])
      assert.throws(() => centsOf(input), Refusal, String(input));
  });

  it('keeps prices and quantities as exact text', () => {
    assert.equal(priceOf('$1.9500'), '1.9500');
    assert.equal(priceOf(2.2), '2.2');
    for (const input of ['1.95001', '-1', '1,95', '', 1e-7])
      assert.throws(() => priceOf(input), Refusal, String(input));
    assert.equal(qtyOf(100), '100');
    for (const input of ['1,000', '-5', '1.0001', '']) assert.throws(() => qtyOf(input), Refusal, input);
  });

  it('finds one by id or name, and refuses to guess', () => {
    const list = [
      { id: 'a', name: 'To do' },
      { id: 'b', name: 'Twin' },
      { id: 'c', name: 'twin' },
    ];
    assert.equal(idOf('status', list, 'to DO'), 'a');
    assert.equal(idOf('status', list, 'b'), 'b');
    assert.throws(() => idOf('status', list, 'Twin'), /More than one status/);
    assert.throws(() => idOf('status', list, 'Nope'), /There is: To do, Twin, twin/);
    const people = [
      { id: 'p', name: 'Sam', email: 'sam@x.test' },
      { id: 'q', name: 'Sam', email: 'sam2@x.test' },
    ];
    assert.equal(personOf(people, 'SAM2@x.test'), 'q');
    assert.throws(() => personOf(people, 'Sam'), /More than one person/);
  });

  it('escapes plain text', () => {
    assert.equal(paragraphs('a <b>\n"c" & d'), '<p>a &lt;b&gt;</p><p>&quot;c&quot; &amp; d</p>');
  });
});

interface Sent {
  readonly action: string;
  readonly dry: boolean;
  readonly body: Record<string, unknown>;
}

const PROJECT = {
  id: ID(1),
  key: 'OPS',
  name: 'Ops',
  status: 'active',
  statuses: [
    { id: 's1', name: 'To do', category: 'todo', isDefault: true },
    { id: 's2', name: 'Done', category: 'done', isDefault: false },
  ],
  sections: [{ id: 'x1', name: 'Week one' }],
  labels: [{ id: 'l1', name: 'Rush' }],
  milestones: [{ id: 'm1', name: 'Launch' }],
  customFields: [{ id: 'f1', name: 'PO', type: 'text' }],
};
const TASK = { id: ID(2), projectId: ID(1), projectKey: 'OPS', key: 'OPS-1', title: 'First', statusId: 's1' };
const READS: Record<string, unknown> = {
  'projects.get': PROJECT,
  'tasks.get': TASK,
  'people.list': [{ id: 'p1', name: 'Pat Lee', email: 'pat@x.test' }],
  'spaces.list': [{ id: 'sp', name: 'Ops' }],
  'programs.get': {
    program: { id: ID(3), key: 'GLOVE', name: 'Gloves', status: 'active' },
    variants: [{ id: ID(4), key: 'XL-BR', name: 'XL Brown', version: 1 }],
  },
  'programs.output_sheet': {
    date: '2026-12-01',
    rows: [
      { buildId: ID(8), outputVersion: 3 },
      { buildId: ID(9), outputVersion: null },
    ],
  },
};

describe('Projects and program tools', () => {
  let client: Client;
  let writes: Sent[];

  const fake: typeof fetch = async (input, init) => {
    const action = new URL(String(input)).pathname.split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (action in READS) return new Response(JSON.stringify({ data: READS[action] }));
    const dry = (init?.headers as Record<string, string>)['x-kitstak-dry-run'] === '1';
    writes.push({ action, dry, body });
    const data =
      action === 'tasks.create_many'
        ? (body.tasks as { title: string }[]).map((task, index) => ({
            ...TASK,
            ...task,
            key: `OPS-${index + 5}`,
            statusId: 's1',
          }))
        : { ...TASK, ...PROJECT, ...(body.patch as object) };
    return new Response(JSON.stringify({ data, ...(dry && { meta: { dryRun: true } }) }));
  };

  async function call(name: string, args: Record<string, unknown>) {
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
  }

  beforeEach(async () => {
    writes = [];
    const server = new McpServer({ name: 't', version: '0' });
    const api = new ProjectsApi('https://projects.test', TOKEN, fake);
    const run = createRunner();
    registerProjectsWriteTools(server, api, run);
    registerProgramsWriteTools(server, api, run);
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  afterEach(() => client.close());

  it('offers no delete or close, and every write takes a dry run', async () => {
    const { tools } = await client.listTools();
    const reads = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    assert.deepEqual(reads.sort(), [
      'programs_get',
      'programs_get_builds',
      'programs_get_output_sheet',
      'programs_list',
      'projects_get_fields',
    ]);
    for (const tool of tools) {
      assert.ok(!/delete|purge|close|reopen|member/.test(tool.name), tool.name);
      if (!reads.includes(tool.name)) assert.ok('dry_run' in (tool.inputSchema.properties ?? {}), tool.name);
    }
  });

  it('creates tasks by name, as a dry run first', async () => {
    const args = {
      project: 'OPS',
      tasks: [
        {
          title: 'A',
          status: 'Done',
          section: 'week one',
          assignee: 'pat@x.test',
          labels: ['Rush'],
          description: 'x < y',
          fields: { PO: '77' },
        },
      ],
    };
    assert.match(
      (await call('projects_create_tasks', { ...args, dry_run: false })).text,
      /dry run of exactly this change first/,
    );
    const dry = await call('projects_create_tasks', args);
    assert.match(dry.text, /"saved": false/);
    assert.ok(!dry.text.includes('OPS-5'), 'no key from a dry run');
    const real = await call('projects_create_tasks', { ...args, dry_run: false });
    assert.match(real.text, /OPS-5/);
    assert.deepEqual(
      writes.map((write) => write.dry),
      [true, false],
    );
    assert.deepEqual(writes[1]!.body, {
      projectId: ID(1),
      tasks: [
        {
          title: 'A',
          description: '<p>x &lt; y</p>',
          statusId: 's2',
          sectionId: 'x1',
          assigneeId: 'p1',
          customFields: { f1: '77' },
          labelIds: ['l1'],
        },
      ],
    });
  });

  it('sends nothing when a name is unknown or nothing changes', async () => {
    assert.match(
      (await call('projects_create_tasks', { project: 'OPS', tasks: [{ title: 'A', status: 'Huh' }] })).text,
      /No status "Huh"/,
    );
    assert.match((await call('projects_update_task', { task: 'OPS-1' })).text, /at least one thing/);
    assert.match(
      (await call('projects_add_setup', { project: 'OPS', kind: 'label', name: 'rush' })).text,
      /already has a label/,
    );
    assert.match(
      (await call('projects_add_setup', { project: 'OPS', kind: 'status', name: 'New' })).text,
      /Give category/,
    );
    assert.match(
      (await call('projects_link_record', { type: 'crm_item', id: 'x' })).text,
      /a project or a task/,
    );
    assert.match(
      (await call('programs_update_settings', { program: 'GLOVE', expected_version: 1 })).text,
      /at least one thing/,
    );
    assert.match(
      (
        await call('programs_plan_builds', {
          program: 'GLOVE',
          builds: [{ variant: 'NOPE', date: '2026-12-01', qty: 5 }],
        })
      ).text,
      /No variant "NOPE"/,
    );
    assert.match(
      (
        await call('programs_add_charge', {
          program: 'GLOVE',
          kind: 'setup',
          label: 'x',
          amount: '1,5',
          charge_on: '2026-12-01',
        })
      ).text,
      /in dollars/,
    );
    assert.equal(writes.length, 0);
  });

  it('sends money as exact cents and prices, and a null to clear', async () => {
    await call('programs_add_charge', {
      program: 'glove',
      kind: 'setup',
      label: 'Setup',
      amount: '$1,250.50',
      charge_on: '2026-12-01',
    });
    await call('programs_set_variant_price', { variant_id: ID(4), price: null });
    await call('programs_edit_price_card', {
      program: 'GLOVE',
      version_id: ID(5),
      expected_version: 2,
      lines: [
        { kind: 'per_unit', price: '1.95' },
        { kind: 'per_unit', variant: 'xl-br', price: 2.2 },
        { kind: 'per_hour', price: '45.50' },
        { kind: 'flat_monthly', price: 500, prorate: true },
      ],
    });
    assert.deepEqual(writes[0]!.body, {
      key: 'GLOVE',
      kind: 'setup',
      chargeOn: '2026-12-01',
      amountCents: '125050',
      label: 'Setup',
    });
    assert.deepEqual(writes[1]!.body, { variantId: ID(4), unitPrice: null });
    assert.deepEqual(writes[2]!.body.lines, [
      { kind: 'per_unit', unitPrice: '1.95' },
      { kind: 'per_unit', variantId: ID(4), unitPrice: '2.2' },
      { kind: 'per_hour', rateCents: 4550 },
      { kind: 'flat_monthly', amountCents: '50000', prorate: true },
    ]);
  });

  const PROGRAM = {
    name: 'Gloves',
    key: 'glove',
    owner: 'pat@x.test',
    start_date: '2026-12-01',
    unit: { singular: 'kit', plural: 'kits' },
    timezone: 'America/Chicago',
    description: 'Kits for <Gripwell>',
    monthly_target: '15,000',
    variants: [
      { name: 'Small', key: 's', default_qty: 100 },
      { name: 'Large', key: 'L', unit_price: '2.20' },
    ],
  };

  it('keeps a variant price even when there are no price lines', async () => {
    await call('programs_create', { ...PROGRAM, price_lines: [] });
    assert.equal((writes[0]!.body.priceCard as { later: boolean }).later, false);
    await call('programs_create', { ...PROGRAM, variants: [{ name: 'Small', key: 'S' }], price_lines: [] });
    assert.equal((writes[1]!.body.priceCard as { later: boolean }).later, true);
  });

  /** The schemas the app parses with, or null when the workspace is not installed. In CI it must be. */
  const projectsSchemas = () =>
    import('../../../apps/projects/src/lib/program-types.ts').catch((error: unknown) => {
      if (process.env.CI) throw error;
      return null;
    });

  it('builds a program the Projects app accepts', async (t) => {
    // Needs the workspace installed (pnpm install at the root).
    const schemas = await projectsSchemas();
    if (!schemas) return t.skip('apps/projects is not installed');
    await call('programs_create', {
      ...PROGRAM,
      price_lines: [
        { kind: 'per_unit', price: '1.95' },
        { kind: 'per_unit', variant: 'l', price: 2.4 },
        { kind: 'per_order', price: 10 },
        { kind: 'per_hour', price: '45' },
        { kind: 'flat_monthly', price: 500, prorate: true },
        { kind: 'monthly_minimum', price: '3000' },
      ],
      one_time_charges: [{ label: 'Setup', amount: '$250', charge_on: '2026-12-01' }],
      customer: { kind: 'core', id: ID(6) },
      crm_deal_id: ID(7),
    });
    const parsed = schemas.programWizardPayloadSchema.parse(writes[0]!.body);
    assert.equal(parsed.basics.description, 'Kits for <Gripwell>');
    assert.equal(parsed.basics.monthlyTargetCents, '1500000');
    await call('programs_add_schedule', {
      program: 'GLOVE',
      name: 'Weekdays',
      pattern: 'weekdays',
      starts_on: '2026-12-07',
      lines: [{ variant: 'XL-BR', qty: 40 }],
    });
    schemas.scheduleInputSchema.parse(writes[1]!.body.input);
    await call('programs_log_output', {
      program: 'GLOVE',
      date: '2026-12-01',
      entries: [{ build_id: ID(8), mode: 'add', qty: 2.5, scrap_qty: 1, note: 'x', mark_done: true }],
    });
    schemas.logOutputInputSchema.parse(writes[2]!.body);
  });

  it('sets a day total with the output version from the sheet, so set works on a day that already has output', async () => {
    const entries = [
      { build_id: ID(8), mode: 'set', qty: 0 },
      { build_id: ID(9), mode: 'set', qty: 12 },
      { build_id: ID(5), mode: 'set', qty: 5, expected_version: 7 },
      { build_id: ID(6), mode: 'add', qty: 1 },
    ];
    const logged = await call('programs_log_output', { program: 'GLOVE', date: '2026-12-01', entries });
    assert.equal(logged.isError, false, logged.text);
    const sent = writes[0]!.body.entries as { buildId: string; expectedVersion?: number | null }[];
    assert.deepEqual(
      sent.map((entry) => entry.expectedVersion),
      [3, null, 7, undefined],
    );
    const schemas = await projectsSchemas();
    schemas?.logOutputInputSchema.parse(writes[0]!.body);
  });

  it('says a save is unsure after a gateway error, and certain after a refusal', async () => {
    const answering = (status: number, body: string) =>
      new ProjectsApi('https://projects.test', TOKEN, async () => new Response(body, { status }));
    const refusal = JSON.stringify({ error: { message: 'No such task.' } });
    await assert.rejects(
      answering(504, '<html>').write('tasks.create', {}, false),
      /may or may not have been saved/,
    );
    await assert.rejects(
      answering(200, 'not json').write('tasks.create', {}, false),
      /may or may not have been saved/,
    );
    await assert.rejects(
      answering(500, refusal).write('tasks.create', {}, false),
      /may or may not have been saved/,
    );
    await assert.rejects(
      answering(404, refusal).write('tasks.create', {}, false),
      (error: Error) => error.message === 'No such task.',
    );
    await assert.rejects(
      answering(504, '<html>').write('tasks.create', {}, true),
      (error: Error) => !error.message.includes('may or may not'),
    );
  });

  it('passes on field problems in plain words', async () => {
    const api = new ProjectsApi(
      'https://projects.test',
      TOKEN,
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION',
              message: 'Some fields need another look.',
              fields: { 'patch.name': 'This needs a name.' },
            },
          }),
          { status: 422 },
        ),
    );
    await assert.rejects(
      api.write('tasks.update', {}, true),
      /Some fields need another look\.\npatch\.name: This needs a name\./,
    );
  });

  it('does not believe a dry run that was not confirmed', async () => {
    const api = new ProjectsApi(
      'https://projects.test',
      TOKEN,
      async () => new Response(JSON.stringify({ data: {} })),
    );
    await assert.rejects(api.write('tasks.update', {}, true), /did not confirm the dry run/);
    assert.deepEqual(await api.read('projects.list'), {});
  });
});
