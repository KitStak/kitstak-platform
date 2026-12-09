/** Crew tools without a database: the tools against a fake endpoint. */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CrewApi } from '../src/crew-api.js';
import { columnsFor, registerCrewImportTools } from '../src/tools-crew-import.js';
import { registerCrewReadTools } from '../src/tools-crew-read.js';
import {
  registerCrewPeopleTools,
  registerCrewScheduleTools,
  registerCrewSetupTools,
} from '../src/tools-crew-write.js';
import { createRunner, Refusal } from '../src/write-run.js';

const TOKEN = `ks_pat_${'a'.repeat(43)}`;
const WEEK = '2026-12-28';

interface Sent {
  readonly action: string;
  readonly dry: boolean;
  readonly body: Record<string, unknown>;
}

const SITE = {
  id: 'site-1',
  code: 'MAIN',
  name: 'Main',
  timezone: 'UTC',
  isDefault: true,
  weekStart: 1,
  version: 3,
  peopleCount: 2,
  areas: [{ id: 'area-1', siteId: 'site-1', code: 'KIT1', name: 'Kitting', position: 0, peopleCount: 1 }],
};
const SITE2 = {
  ...SITE,
  id: 'site-2',
  code: 'KS2',
  name: 'Second',
  isDefault: false,
  areas: [{ id: 'area-2', siteId: 'site-2', code: 'KIT1', name: 'Kitting', position: 0, peopleCount: 0 }],
};
const MARIA = {
  id: 'p-1',
  number: '1001',
  firstName: 'Maria',
  lastName: 'Lopez',
  preferredName: null,
  kind: 'employee',
  status: 'active',
  homeSiteId: 'site-2',
  homeSiteName: 'Second',
  usualAreaName: null,
  laborClassName: null,
  leadName: null,
  agencyName: null,
  startDate: '2026-11-03',
  endDate: null,
  version: 4,
  agencyRef: null,
  language: 'en',
};
const TEMPLATE = {
  id: 't-1',
  siteId: 'site-1',
  siteName: 'Main',
  areaName: null,
  code: 'FIRST',
  name: 'First',
  startTime: '06:00:00',
  endTime: '14:30:00',
  unpaidBreakMinutes: 30,
  paidBreakMinutes: 0,
  weekdays: [1, 2],
  defaultHeadcount: 2,
};
const IMPORT = {
  id: 'imp-1',
  fileName: 'API token: people',
  status: 'checked',
  totalRows: 2,
  counts: { create: 2 },
  undoUntil: null,
};
const READS: Record<string, unknown> = {
  'sites.list': [SITE, SITE2],
  'labor_classes.list': [
    {
      id: 'lc-1',
      code: 'PACK',
      name: 'Packer',
      kind: 'temp_agency',
      isDefault: false,
      fromPulse: false,
      peopleCount: 0,
    },
  ],
  'agencies.list': [
    { id: 'ag-1', name: 'Brightway', email: null, phone: null, kinds: ['temp_agency'], activePeople: 1 },
  ],
  'templates.list': [TEMPLATE, { ...TEMPLATE, id: 't-2', siteId: 'site-2' }],
  'people.list': [MARIA, { ...MARIA, id: 'p-2', number: '10015' }],
  'people.get': MARIA,
  'schedule.week': {
    site: { code: 'MAIN', name: 'Main' },
    weekStart: WEEK,
    state: { status: 'draft', publishCount: 0, changedSincePublish: false },
    pendingRequests: 0,
    shifts: [
      {
        id: 's-1',
        version: 2,
        workDate: WEEK,
        timeLabel: '6:00 AM to 2:30 PM',
        unpaidBreakMinutes: 30,
        headcount: 2,
        openSlots: 1,
        areaName: null,
        templateCode: 'FIRST',
        note: null,
        assignments: [
          { personName: 'Maria Lopez', personNumber: '1001', warnings: [{ text: 'Over 40 hours' }] },
        ],
      },
    ],
  },
  'imports.template': [
    { key: 'employee_number', required: false },
    { key: 'first_name', required: true },
    { key: 'last_name', required: true },
    { key: 'phone', required: false, aliases: ['mobile', 'Phone number'] },
  ],
  'imports.get': IMPORT,
  'imports.rows': { rows: [], total: 0 },
};
const WRITES: Record<string, (body: Record<string, unknown>) => unknown> = {
  'people.create_many': (body) =>
    (body.people as unknown[]).map((_, index) => ({
      id: `new-${index}`,
      number: `T-${index}`,
      created: true,
    })),
  'people.update_many': () => [{ ...MARIA, preferredName: 'Mari', version: 5 }],
  'sites.update': () => ({ ...SITE, name: 'New name' }),
  'areas.update': () => ({ ...SITE.areas[0], name: 'Line 1' }),
  'labor_classes.update': () => ({ code: 'PACK', name: 'Packers', kind: 'temp_agency' }),
  'agencies.update': () => ({ name: 'Brightway', email: 'x@y.example', phone: null }),
  'templates.update': () => ({ ...TEMPLATE, defaultHeadcount: 3 }),
  'shifts.create': () => ({ id: 's-9' }),
  'shifts.update': () => ({ id: 's-1', version: 3 }),
  'shifts.assign': () => ({ id: 'a-1', warnings: [{ text: 'Over 40 hours' }] }),
  'shifts.add_from_templates': () => ({ added: 2, skipped: 0 }),
  'shifts.assign_crew': () => ({ assigned: 1, alreadyOn: 0, needReason: 0, withWarnings: 0, shifts: 1 }),
  'schedule.copy_last_week': () => ({ shifts: 2, people: 1, leftOff: 0 }),
  'imports.create': () => IMPORT,
  'imports.commit': () => ({ written: 2, create: 2, lookalike: 0, error: 0 }),
  'imports.undo': () => ({ removed: 2, restored: 0 }),
};

describe('Crew tools', () => {
  let client: Client;
  let writes: Sent[];

  const fake: typeof fetch = async (input, init) => {
    const action = new URL(String(input)).pathname.split('/').pop()!;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), `Bearer ${TOKEN}`);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (action === 'people.list' && body.number !== undefined)
      return new Response(JSON.stringify({ data: body.number === '1001' ? [MARIA] : [] }));
    if (action in READS) return new Response(JSON.stringify({ data: READS[action] }));
    const dry = headers.get('x-kitstak-dry-run') === '1';
    writes.push({ action, dry, body });
    const data = WRITES[action]?.(body) ?? { id: 'new' };
    return new Response(JSON.stringify({ data, ...(dry && { meta: { dryRun: true } }) }));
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
  /** What one dry run sent to Crew. */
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
    const api = new CrewApi('https://crew.test', TOKEN, fake);
    const run = createRunner();
    registerCrewReadTools(server, api);
    registerCrewSetupTools(server, api, run);
    registerCrewPeopleTools(server, api, run);
    registerCrewScheduleTools(server, api, run);
    registerCrewImportTools(server, api, run);
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  afterEach(() => client.close());

  it('offers no delete, pay, PIN, role or send tool, and every write of records takes a dry run', async () => {
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    assert.deepEqual(readOnly.sort(), [
      'crew_get_person',
      'crew_get_schedule',
      'crew_get_setup',
      'crew_import_columns',
      'crew_import_rows',
      'crew_list_people',
    ]);
    for (const tool of tools) {
      assert.ok(!/delete|remove|archive|pay|wage|pin|badge|role|publish|send/.test(tool.name), tool.name);
      if (!readOnly.includes(tool.name) && tool.name !== 'crew_import_check')
        assert.ok('dry_run' in (tool.inputSchema.properties ?? {}), tool.name);
      assert.ok(!/[–—]/.test(`${tool.description}`), tool.name);
    }
    const fields = JSON.stringify(tools.find((tool) => tool.name === 'crew_add_people')!.inputSchema);
    for (const word of ['wage', 'badge', 'emergency', 'login', '"pin'])
      assert.ok(!fields.includes(word), word);
  });

  it('reads setup, people and the week', async () => {
    const setup = JSON.parse((await call('crew_get_setup', {})).text);
    assert.deepEqual(setup.sites[0].areas, [{ code: 'KIT1', name: 'Kitting', people: 1 }]);
    assert.equal(setup.shift_templates[0].days, 'Mon Tue');
    assert.equal(
      JSON.parse(
        (await call('crew_list_people', { site: 'ks2', agency: 'brightway', labor_class: 'PACK' })).text,
      ).people.length,
      2,
    );
    assert.equal(JSON.parse((await call('crew_get_person', { person: '1001' })).text).name, 'Maria Lopez');
    assert.match((await call('crew_get_person', { person: '100' })).text, /No person has the number/);
    const week = JSON.parse((await call('crew_get_schedule', { site: 'MAIN' })).text);
    assert.equal(week.sent, false);
    assert.deepEqual(week.shifts[0].people, [
      { number: '1001', name: 'Maria Lopez', warnings: ['Over 40 hours'] },
    ]);
  });

  it('saves only after a dry run of the same change, once', async () => {
    const args = { people: [{ first_name: 'Ana', last_name: 'Ruiz' }] };
    assert.match((await call('crew_add_people', { ...args, dry_run: false })).text, /dry run/);
    assert.deepEqual(JSON.parse((await call('crew_add_people', args)).text), {
      dry_run: true,
      saved: false,
      added: 1,
      people: [{ number: 'T-0', name: 'Ana Ruiz' }],
    });
    assert.equal(
      (await call('crew_add_people', { people: [{ first_name: 'Ana', last_name: 'Other' }], dry_run: false }))
        .isError,
      true,
    );
    assert.equal(JSON.parse((await call('crew_add_people', { ...args, dry_run: false })).text).saved, true);
    assert.equal((await call('crew_add_people', { ...args, dry_run: false })).isError, true);
    assert.deepEqual(
      writes.map((sent) => sent.dry),
      [true, false],
    );
  });

  it('turns codes, names and numbers into what Crew takes', async () => {
    assert.deepEqual(
      await dry('crew_add_people', {
        people: [
          {
            first_name: 'Tia',
            last_name: 'Temp',
            agency: 'Brightway',
            labor_class: 'pack',
            area: 'KIT1',
            lead: '1001',
            phone: '555',
          },
        ],
      }),
      {
        people: [
          {
            person: {
              firstName: 'Tia',
              lastName: 'Temp',
              kind: 'temp',
              status: 'active',
              language: 'en',
              usualAreaId: 'area-1',
              laborClassId: 'lc-1',
              leadPersonId: 'p-1',
              agencyVendorId: 'ag-1',
              phone: '555',
            },
          },
        ],
      },
    );
    // The area is looked up at the person's own site, and only what was given is sent.
    assert.deepEqual(
      await dry('crew_update_people', { people: [{ person: '1001', area: 'KIT1', lead: null }] }),
      { people: [{ personId: 'p-1', version: 4, patch: { usualAreaId: 'area-2', leadPersonId: null } }] },
    );
    assert.deepEqual(
      await dry('crew_update_people', {
        people: [{ person: '1001', status: 'ended', end_date: '2026-12-01' }],
      }),
      { people: [{ personId: 'p-1', version: 4, patch: { status: 'ended', endDate: '2026-12-01' } }] },
    );
    assert.deepEqual(
      await dry('crew_save_site', { code: 'KS3', name: 'Third', time_zone: 'UTC', week_starts: 'Sun' }),
      { code: 'KS3', name: 'Third', timezone: 'UTC', weekStart: 0 },
    );
    assert.deepEqual(await dry('crew_save_site', { change: 'main', name: 'New name' }), {
      siteId: 'site-1',
      version: 3,
      patch: { name: 'New name' },
    });
    assert.deepEqual(await dry('crew_save_area', { site: 'KS2', change: 'KIT1', name: 'Line 1' }), {
      areaId: 'area-2',
      patch: { name: 'Line 1' },
    });
    assert.deepEqual(await dry('crew_save_labor_class', { change: 'PACK', name: 'Packers' }), {
      classId: 'lc-1',
      patch: { name: 'Packers' },
    });
    assert.deepEqual(await dry('crew_save_agency', { change: 'brightway', email: 'x@y.example' }), {
      vendorId: 'ag-1',
      patch: { email: 'x@y.example' },
    });
    assert.deepEqual(
      await dry('crew_save_shift_template', { site: 'Main', change: 'FIRST', people: 3, area: null }),
      { templateId: 't-1', patch: { defaultHeadcount: 3, areaId: null } },
    );
    assert.deepEqual(
      await dry('crew_add_shifts_from_templates', { site: 'KS2', week: WEEK, templates: ['FIRST'] }),
      { siteId: 'site-2', weekStart: WEEK, templateIds: ['t-2'] },
    );
    assert.deepEqual(
      await dry('crew_add_shift', { site: 'MAIN', date: WEEK, template: 'FIRST', people: 3 }),
      { siteId: 'site-1', workDate: WEEK, templateId: 't-1', headcount: 3 },
    );
    assert.deepEqual(
      await dry('crew_change_shift', { shift_id: 's-1', version: 2, start: '07:00', lead: '1001' }),
      { shiftId: 's-1', version: 2, startTime: '07:00', leadPersonId: 'p-1' },
    );
    assert.deepEqual(await dry('crew_assign_person', { shift_id: 's-1', person: '1001' }), {
      shiftId: 's-1',
      personId: 'p-1',
    });
    assert.deepEqual(
      await dry('crew_assign_crew', { site: 'MAIN', week: WEEK, template: 'FIRST', people: ['1001'] }),
      { siteId: 'site-1', weekStart: WEEK, templateId: 't-1', personIds: ['p-1'] },
    );
    assert.deepEqual(await dry('crew_copy_last_week', { site: 'MAIN', week: WEEK }), {
      siteId: 'site-1',
      weekStart: WEEK,
    });
  });

  it('refuses before it sends', async () => {
    const refused: [string, Record<string, unknown>, RegExp][] = [
      ['crew_save_site', { name: 'X' }, /code, time_zone, week_starts/],
      ['crew_save_site', { change: 'MAIN', time_zone: 'UTC' }, /changed in Crew/],
      ['crew_save_site', { change: 'MAIN' }, /./],
      ['crew_save_agency', { change: 'Brightway', notes: 'x' }, /changed in Crew/],
      ['crew_save_shift_template', { site: 'MAIN', code: 'X' }, /name, start, end/],
      [
        'crew_add_people',
        { people: [{ first_name: 'A', last_name: 'B', agency: 'Nope' }] },
        /No agency "Nope"/,
      ],
      ['crew_update_people', { people: [{ person: '1001' }] }, /./],
      [
        'crew_update_people',
        {
          people: [
            { person: '1001', kind: 'temp' },
            { person: '1001', kind: 'seasonal' },
          ],
        },
        /twice/,
      ],
      ['crew_change_shift', { shift_id: 's-1', version: 2, area: 'KIT1' }, /site of the area/],
      ['crew_import_check', { headers: ['first_name'] }, /headers and rows/],
      ['crew_import_check', { headers: ['first_name', 'x'], rows: [['a', 'b']] }, /mapping what "x" is/],
      [
        'crew_import_check',
        { headers: ['first_name', 'x'], rows: [['a', 'b']], mapping: { x: null } },
        /last_name/,
      ],
      ['crew_change_shift', { shift_id: 's-1', version: 2, start: '24:00' }, /06:00/],
      ['crew_import_check', { headers: ['first_name', 'last_name'], rows: [['a', 'b', 'c']] }, /more cells/],
      ['crew_import_check', { import_id: 'imp-1', mapping: { a: null } }, /when it is new/],
    ];
    for (const [name, args, words] of refused) {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
      assert.match(result.text, words, name);
    }
    assert.deepEqual(writes, []);
  });

  it('matches headers to columns', () => {
    const known = [
      { key: 'first_name', required: true },
      { key: 'last_name', required: true },
    ];
    assert.deepEqual(
      columnsFor(
        ['First Name', 'LAST-NAME', 'Phone Number'],
        [...known, { key: 'phone', required: false, aliases: ['phone number'] }],
      ),
      ['first_name', 'last_name', 'phone'],
    );
    assert.throws(
      () => columnsFor(['First Name', 'Last name', 'Shoe size', 'Wage'], known),
      /"Shoe size", "Wage" is, or null/,
    );
    assert.deepEqual(columnsFor(['First Name', 'Last name', 'Shoe size'], known, { 'Shoe size': null }), [
      'first_name',
      'last_name',
      null,
    ]);
    assert.deepEqual(columnsFor(['a', 'b'], known, { a: 'first_name', b: 'last_name' }), [
      'first_name',
      'last_name',
    ]);
    assert.throws(() => columnsFor(['a'], known, { z: 'first_name' }), Refusal);
  });

  it('puts a file on the import page, checks it, and saves it after a dry run', async () => {
    const checked = JSON.parse(
      (
        await call('crew_import_check', {
          headers: ['first_name', 'last_name', 'Cell'],
          rows: [
            ['Ana', 'Ruiz', 5550101],
            ['Bo', 'Chen', null],
          ],
          mapping: { Cell: 'phone' },
        })
      ).text,
    );
    assert.equal(checked.people_saved, 0);
    assert.deepEqual(
      writes.map((sent) => [sent.action, sent.dry]),
      [
        ['imports.create', false],
        ['imports.add_rows', false],
        ['imports.check', false],
      ],
    );
    assert.deepEqual(writes[0]!.body, {
      headers: ['first_name', 'last_name', 'Cell'],
      columns: ['first_name', 'last_name', 'phone'],
    });
    assert.deepEqual(writes[1]!.body, {
      batchId: 'imp-1',
      rows: [
        { n: 2, cells: ['Ana', 'Ruiz', '5550101'] },
        { n: 3, cells: ['Bo', 'Chen', ''] },
      ],
    });
    assert.equal((await call('crew_import_save', { import_id: 'imp-1', dry_run: false })).isError, true);
    assert.equal(JSON.parse((await call('crew_import_save', { import_id: 'imp-1' })).text).people_added, 2);
    assert.equal(
      JSON.parse((await call('crew_import_save', { import_id: 'imp-1', dry_run: false })).text).saved,
      true,
    );
    for (const name of ['crew_import_undo', 'crew_import_discard'])
      assert.equal((await call(name, { import_id: 'imp-1' })).isError, false, name);
  });

  it('takes a file that was not sent whole off the import page', async () => {
    const sent: string[] = [];
    const api = new CrewApi('https://crew.test', TOKEN, async (input) => {
      const action = new URL(String(input)).pathname.split('/').pop()!;
      sent.push(action);
      if (action === 'imports.add_rows')
        return new Response(JSON.stringify({ error: { message: 'Too many requests.' } }), { status: 429 });
      return new Response(JSON.stringify({ data: READS[action] ?? IMPORT }));
    });
    const server = new McpServer({ name: 't', version: '0' });
    registerCrewImportTools(server, api, createRunner());
    const [a, b] = InMemoryTransport.createLinkedPair();
    const other = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), other.connect(b)]);
    const result = (await other.callTool({
      name: 'crew_import_check',
      arguments: { headers: ['first_name', 'last_name'], rows: [['a', 'b']] },
    })) as { content: { text: string }[]; isError?: boolean };
    await other.close();
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /Too many requests[\s\S]*taken off the import page/);
    assert.deepEqual(sent, ['imports.template', 'imports.create', 'imports.add_rows', 'imports.discard']);
  });
});
