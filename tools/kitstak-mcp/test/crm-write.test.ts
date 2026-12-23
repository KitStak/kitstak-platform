/**
 * CRM write tools without a database: value conversion, the API client's safety rules, and the tools
 * themselves through an MCP client against a fake CRM.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { appOrigin, loadConfig } from '../src/config.js';
import { AppApiError } from '../src/app-api.js';
import { CrmApi } from '../src/crm-api.js';
import { convertFields, textDoc, type CrmColumn } from '../src/crm-values.js';
import { registerCrmWriteTools } from '../src/tools-crm-write.js';
import { createRunner } from '../src/write-run.js';

const TOKEN = `ks_pat_${'a'.repeat(43)}`;
const BOARD = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';
const LINKED = '33333333-3333-4333-8333-333333333333';

const column = (title: string, type: string, settings: CrmColumn['settings'] = null): CrmColumn => ({
  id: `44444444-4444-4444-8444-${title.length.toString().padStart(12, '0')}`,
  key: title.toLowerCase().replace(/\W+/g, '_'),
  title,
  type,
  scope: 'item',
  settings,
});

const COLUMNS: CrmColumn[] = [
  column('Name', 'name'),
  column('Stage', 'status', {
    labels: [
      { id: 'won', name: 'Won' },
      { id: 'lost', name: 'Lost' },
      { id: 'default', name: '', isDefault: true },
    ],
  }),
  column('Source', 'dropdown', { labels: [{ id: 'ref', name: 'Referral' }] }),
  column('Owner', 'people'),
  column('Close date', 'date'),
  column('Run', 'timeline'),
  column('Value', 'currency', { currency: 'USD' }),
  column('Units', 'number'),
  column('Email', 'email'),
  column('Active', 'checkbox'),
  column('Account', 'connect_boards'),
  column('Score', 'formula'),
  column('Notes', 'long_text'),
];
const MEMBERS = [
  { userId: 'u1', name: 'Pat Lee', email: 'pat@acme.test' },
  { userId: 'u2', name: 'Sam Roy', email: 'sam@acme.test' },
  { userId: 'u3', name: 'Sam Roy', email: 'sam2@acme.test' },
];

describe('convertFields', () => {
  it('converts every kind of value by column title, in any case', () => {
    const { values, problems } = convertFields(
      {
        stage: 'won',
        Source: ['Referral'],
        Owner: ['pat@acme.test'],
        'Close date': '2026-12-01 14:30',
        Run: '2026-12-01 to 2026-12-31',
        Value: '$1,250.50',
        Units: 12,
        Email: 'a@b.test',
        Active: 'yes',
        Account: LINKED,
        Notes: null,
      },
      COLUMNS,
      MEMBERS,
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(values, {
      stage: { labelId: 'won' },
      source: { labelIds: ['ref'] },
      owner: { ids: ['u1'] },
      close_date: { date: '2026-12-01', time: '14:30' },
      run: { from: '2026-12-01', to: '2026-12-31' },
      value: { amount: 1250.5, currency: 'USD' },
      units: 12,
      email: { email: 'a@b.test' },
      active: true,
      account: { itemIds: [LINKED] },
      notes: null,
    });
  });

  it('reports every problem and guesses nothing', () => {
    const { values, problems } = convertFields(
      {
        Stage: 'Maybe',
        Owner: 'Sam Roy',
        Nope: 1,
        Score: 5,
        'Close date': '12/01/2026',
        Units: 'many',
        Name: 'x',
        Account: 'Acme',
      },
      COLUMNS,
      MEMBERS,
    );
    assert.deepEqual(values, {});
    assert.equal(problems.length, 8);
    const text = problems.join('\n');
    assert.match(text, /no label "Maybe" \(labels: Won, Lost\)/);
    assert.match(text, /more than one person is called "Sam Roy"/);
    assert.match(text, /Nope: no such column/);
    assert.match(text, /worked out by KitStak/);
    assert.match(text, /use a real YYYY-MM-DD date/);
  });

  it('refuses clearing a computed column, an empty number and a column given twice', () => {
    const { problems } = convertFields(
      { Score: null, Units: '', Stage: 'Won', stage: 'Lost' },
      COLUMNS,
      MEMBERS,
    );
    assert.equal(problems.length, 3);
  });

  it('refuses numbers it would have to guess, and impossible dates', () => {
    const bad = (fields: Record<string, unknown>) => {
      const { values, problems } = convertFields(fields, COLUMNS, MEMBERS);
      assert.deepEqual(values, {}, JSON.stringify(fields));
      assert.equal(problems.length, 1, JSON.stringify(fields));
    };
    for (const value of ['1,5', '1.234,56', '1,25', ' ', '$', ',', '0x10', '1e3', 'NaN', Number.NaN, true])
      bad({ Units: value });
    for (const value of ['1,5', { amount: ' ', currency: 'USD' }, '12 USD']) bad({ Value: value });
    for (const value of ['2026-02-30', '2026-13-01', '2026-12-01 25:99']) bad({ 'Close date': value });
    for (const value of ['2026-01-01 to 2026-02-01 to 2026-03-01', '2026-03-01 to 2026-02-01', '2026-03-01'])
      bad({ Run: value });
    assert.deepEqual(convertFields({ Units: '-1,250.5', Value: 12 }, COLUMNS, MEMBERS).values, {
      units: -1250.5,
      value: { amount: 12, currency: 'USD' },
    });
  });

  it('sets a column whose key is an object property name', () => {
    const columns = [column('Constructor', 'text'), column('toString', 'text')];
    const { values, problems } = convertFields({ Constructor: 'a', toString: 'b' }, columns, []);
    assert.deepEqual(problems, []);
    assert.deepEqual(Object.entries(values), [
      ['constructor', 'a'],
      ['tostring', 'b'],
    ]);
  });

  it('makes a comment with no mentions', () => {
    const doc = textDoc('Hi @Pat Lee\n\nBye');
    assert.equal(doc.content.length, 3);
    assert.ok(!JSON.stringify(doc).includes('mention'));
  });
});

describe('config', () => {
  const base = { KITSTAK_MCP_DATABASE_URL: 'postgres://x', KITSTAK_MCP_ORG: 'acme' };

  it('has no token by default and sends one over https only', () => {
    assert.equal(loadConfig(base).apiToken, null);
    assert.equal(loadConfig({ ...base, KITSTAK_MCP_API_TOKEN: TOKEN }).apiToken, TOKEN);
    assert.equal(appOrigin('X', 'https://crm.test/path?q=1'), 'https://crm.test');
    assert.equal(appOrigin('X', 'http://localhost:3100'), 'http://localhost:3100');
    assert.throws(() => appOrigin('X', 'http://crm.test'), /https/);
    assert.throws(() => appOrigin('X', 'http://localhost.evil.test'), /https/);
    assert.throws(() => appOrigin('X', 'crm.test'), /full address/);
  });

  it('never repeats a bad token', () => {
    assert.throws(
      () => loadConfig({ ...base, KITSTAK_MCP_API_TOKEN: 'ks_live_supersecret' }),
      (error: Error) => !error.message.includes('supersecret'),
    );
  });
});

const reply = (
  data: unknown,
  init: { status?: number; meta?: unknown; headers?: Record<string, string> } = {},
) =>
  new Response(JSON.stringify({ ok: true, data, ...(init.meta ? { meta: init.meta } : {}) }), {
    status: init.status ?? 200,
    headers: init.headers,
  });

describe('CrmApi', () => {
  it('never follows a redirect with the token', async () => {
    let seen: RequestInit | undefined;
    const api = new CrmApi('https://crm.test', TOKEN, async (_url, init) => {
      seen = init;
      return reply([]);
    });
    await api.members();
    assert.equal(seen?.redirect, 'error');
    assert.equal((seen?.headers as Record<string, string>).authorization, `Bearer ${TOKEN}`);
  });

  it('does not believe a dry run the CRM did not confirm', async () => {
    const api = new CrmApi('https://crm.test', TOKEN, async () => reply({ id: ITEM }));
    await assert.rejects(api.write('POST', '/x', {}, true), /did not confirm the dry run/);
  });

  it('says what is unknown after a failed write, and never shows the token', async () => {
    const api = new CrmApi('https://crm.test', TOKEN, async () => {
      throw new Error(`socket closed ${TOKEN}`);
    });
    await assert.rejects(api.write('POST', '/x', {}, false), (error: unknown) => {
      assert.ok(error instanceof AppApiError);
      assert.match(error.message, /may or may not have been saved/);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    });
    await assert.rejects(api.members(), /Nothing was changed/);
  });

  it('passes on refusals, field problems and wait times', async () => {
    const refuse = (status: number, error: unknown, headers?: Record<string, string>) =>
      new CrmApi(
        'https://crm.test',
        TOKEN,
        async () => new Response(JSON.stringify({ ok: false, error }), { status, headers }),
      );
    await assert.rejects(
      refuse(422, {
        code: 'VALIDATION_FAILED',
        message: 'Some fields are invalid',
        fields: { 'body.name': 'Too long' },
        details: { issues: [{ path: 'body.name', message: 'Too long' }] },
      }).members(),
      /Some fields are invalid\nbody\.name: Too long$/,
    );
    await assert.rejects(
      refuse(422, {
        code: 'VALIDATION',
        message: 'Check the form.',
        fields: { name: 'Give it a name.' },
      }).members(),
      /Check the form\.\nname: Give it a name\.$/,
    );
    await assert.rejects(
      refuse(429, { message: 'Too many requests.' }, { 'retry-after': '12' }).members(),
      /Try again in 12 seconds/,
    );
    await assert.rejects(
      new CrmApi('https://crm.test', TOKEN, async () => new Response('<html>', { status: 502 })).members(),
      /status 502/,
    );
  });
});

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly dry: boolean;
  readonly body: unknown;
}

describe('CRM write tools', () => {
  let client: Client;
  let writes: Sent[];
  let oddReply: boolean;

  const fakeCrm: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      if (path === '/api/v1/boards')
        return reply([
          { id: BOARD, name: 'Deals', kind: 'deals', workspaceId: 'w' },
          { id: LINKED, name: 'Twin' },
          { id: ITEM, name: 'Twin' },
        ]);
      if (path.endsWith('/columns')) return reply(COLUMNS);
      if (path.endsWith('/groups'))
        return reply([
          { id: 'g1', title: 'Open' },
          { id: 'g2', title: 'Closed' },
        ]);
      if (path === '/api/v1/members') return reply(MEMBERS);
      if (path === `/api/v1/items/${ITEM}`) {
        return reply({
          item: {
            id: ITEM,
            boardId: BOARD,
            groupId: 'g1',
            parentItemId: null,
            name: 'Acme',
            values: { stage: { labelId: 'lost' } },
          },
          columns: COLUMNS,
        });
      }
      return new Response(JSON.stringify({ ok: false, error: { message: 'not faked' } }), { status: 404 });
    }
    const dry = (init?.headers as Record<string, string>)['x-kitstak-dry-run'] === '1';
    const body = JSON.parse(String(init?.body)) as {
      items?: { name: string; values: unknown }[];
      name?: string;
      values?: unknown;
    };
    writes.push({ method, path, dry, body });
    if (oddReply) return reply(null);
    const made = body.items
      ? body.items.map((item) => ({ id: ITEM, ...item }))
      : { id: ITEM, name: body.name ?? 'Acme', values: body.values ?? {} };
    return reply(made, { meta: dry ? { dryRun: true } : undefined });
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
    oddReply = false;
    const server = new McpServer({ name: 't', version: '0' });
    registerCrmWriteTools(server, new CrmApi('https://crm.test', TOKEN, fakeCrm), createRunner());
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'c', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
  });
  afterEach(() => client.close());

  it('offers no delete, and marks every write as a write', async () => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 11);
    for (const tool of tools) {
      assert.ok(!/delete|purge|remove/.test(tool.name), tool.name);
      assert.equal(tool.annotations?.readOnlyHint, tool.name === 'crm_get_board_fields', tool.name);
      if (tool.name !== 'crm_get_board_fields')
        assert.ok('dry_run' in (tool.inputSchema.properties ?? {}), tool.name);
    }
  });

  it('is a dry run unless told otherwise, and saves only after a dry run passed', async () => {
    const args = { board: 'Deals', group: 'Open', items: [{ name: 'Acme', fields: { Stage: 'Won' } }] };
    const early = await call('crm_create_items', { ...args, dry_run: false });
    assert.equal(early.isError, true);
    assert.match(early.text, /dry run of exactly this change first/);
    assert.equal(writes.length, 0);

    const dry = await call('crm_create_items', args);
    assert.match(dry.text, /"saved": false/);
    assert.ok(!dry.text.includes(ITEM), 'no id from a dry run');
    assert.equal(writes.at(-1)?.dry, true);

    const real = await call('crm_create_items', { ...args, dry_run: false });
    assert.match(real.text, /"saved": true/);
    assert.deepEqual(writes.at(-1), {
      method: 'POST',
      path: `/api/v1/boards/${BOARD}/items/bulk`,
      dry: false,
      body: { groupId: 'g1', items: [{ name: 'Acme', values: { stage: { labelId: 'won' } } }] },
    });
    // That dry run is used up, so the same save again needs a new look.
    assert.equal((await call('crm_create_items', { ...args, dry_run: false })).isError, true);
    // Another tool has not had its own dry run yet.
    assert.equal((await call('crm_update_item', { item_id: ITEM, name: 'B', dry_run: false })).isError, true);
  });

  it('a dry run unlocks only the change it showed', async () => {
    await call('crm_update_item', { item_id: ITEM, fields: { Stage: 'Won' } });
    const other = await call('crm_update_item', { item_id: ITEM, fields: { Stage: 'Lost' }, dry_run: false });
    assert.equal(other.isError, true);
    assert.ok(writes.every((write) => write.dry));
    // The order of keys does not matter.
    assert.equal(
      (await call('crm_update_item', { fields: { Stage: 'Won' }, dry_run: false, item_id: ITEM })).isError,
      false,
    );
  });

  it('never reports a confirmed save as failed', async () => {
    await call('crm_create_items', { board: 'Deals', items: [{ name: 'Odd' }] });
    oddReply = true;
    const result = await call('crm_create_items', {
      board: 'Deals',
      items: [{ name: 'Odd' }],
      dry_run: false,
    });
    assert.equal(result.isError, false);
    assert.match(result.text, /"saved": true/);
    assert.match(result.text, /do not save it again/);
  });

  it('sends nothing when a value is wrong, and names the record', async () => {
    const result = await call('crm_create_items', {
      board: 'Deals',
      items: [{ name: 'Good' }, { name: 'Bad', fields: { Stage: 'Huh' } }],
    });
    assert.equal(result.isError, true);
    assert.match(result.text, /Record 2 \(Bad\), Stage: no label "Huh"/);
    assert.equal(writes.length, 0);
  });

  it('a failed dry run does not unlock saving', async () => {
    const bad = { board: 'Deals', items: [{ name: 'Bad', fields: { Nope: 1 } }] };
    await call('crm_create_items', bad);
    assert.match(
      (await call('crm_create_items', { ...bad, dry_run: false })).text,
      /exactly this change first/,
    );
    assert.equal(writes.length, 0);
  });

  it('refuses an unclear board and caps the batch', async () => {
    assert.match(
      (await call('crm_create_items', { board: 'Twin', items: [{ name: 'x' }] })).text,
      /More than one board/,
    );
    assert.match(
      (await call('crm_create_items', { board: 'Missing', items: [{ name: 'x' }] })).text,
      /No board/,
    );
    const many = Array.from({ length: 101 }, () => ({ name: 'x' }));
    assert.equal((await call('crm_create_items', { board: 'Deals', items: many })).isError, true);
    assert.equal(writes.length, 0);
  });

  it('shows before and after for an update', async () => {
    const result = await call('crm_update_item', { item_id: ITEM, fields: { Stage: 'Won' } });
    const data = JSON.parse(result.text) as { changed: unknown };
    assert.deepEqual(data.changed, [
      { field: 'Stage', before: { labelId: 'lost' }, after: { labelId: 'won' } },
    ]);
    assert.match((await call('crm_update_item', { item_id: ITEM })).text, /at least one field/);
  });

  it('does not add a column or group that is already there', async () => {
    assert.match(
      (await call('crm_add_column', { board: 'Deals', title: 'stage', type: 'text' })).text,
      /already has a column/,
    );
    assert.match(
      (await call('crm_add_group', { board: 'Deals', title: 'open' })).text,
      /already has a group/,
    );
    assert.match(
      (await call('crm_add_column', { board: 'Deals', title: 'Acc', type: 'connect_boards' })).text,
      /connect_to/,
    );
    assert.equal(writes.length, 0);
  });
});
