import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MODULES } from '@kitstak/entitlements/modules';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  COMPARATORS,
  RUN_STATUSES,
  WORKFLOW_APPS,
  WorkflowInputError,
  claimRun,
  countRuns,
  createDefinition,
  evaluateCondition,
  evaluateConditions,
  finishRun,
  getDefinition,
  listDefinitions,
  listRuns,
  markChecked,
  parseConditions,
  recordRun,
  releaseRuns,
  removeDefinitions,
  removeScopeDefinitions,
  runWorkflows,
  updateDefinition,
  type ActionHandler,
  type WorkflowExecutor,
} from '../src';

vi.setConfig({ testTimeout: 60_000 });

const migration = readFileSync(new URL('../../../db/drizzle/0069_workflow.sql', import.meta.url), 'utf8');
const NOW = new Date('2026-12-15T12:00:00Z');

describe('the workflow contract', () => {
  it('names exactly the licensable apps, in code and in both tables', () => {
    expect([...WORKFLOW_APPS]).toEqual([...MODULES]);
    const lists = [...migration.matchAll(/app text NOT NULL CHECK \(app IN \(([^)]+)\)\)/g)].map((m) =>
      m[1]!.split(',').map((name) => name.trim().replaceAll("'", '')),
    );
    expect(lists).toEqual([[...MODULES], [...MODULES]]);
  });

  it('has the same run states in code and in the table', () => {
    const list = /status text NOT NULL CHECK \(status IN \(([^)]+)\)\)/.exec(migration)?.[1];
    expect(list?.split(',').map((name) => name.trim().replaceAll("'", ''))).toEqual([...RUN_STATUSES]);
  });

  it('keeps both tables closed: row level security on, nothing for PUBLIC, only the organization locks', () => {
    for (const table of ['workflow_definitions', 'workflow_runs'])
      expect(migration).toContain(`ALTER TABLE core.${table} ENABLE ROW LEVEL SECURITY`);
    expect(migration).toContain('REVOKE ALL ON core.workflow_definitions, core.workflow_runs FROM PUBLIC');
    const policies = migration.match(/CREATE POLICY [^;]+;/g) ?? [];
    expect(policies).toHaveLength(2);
    for (const policy of policies) expect(policy).toMatch(/_org ON core\.workflow_\w+ AS RESTRICTIVE/);
    expect(migration).not.toMatch(/GRANT /);
  });

  it('refuses what it never stores before any statement runs', async () => {
    const calls: unknown[] = [];
    const db: WorkflowExecutor = {
      execute: async (query) => {
        calls.push(query);
        return { rows: [] };
      },
    };
    const good = { orgId: randomUUID(), app: 'crm' } as const;
    const rule = { kind: 'item_created', name: 'Rule' };
    const bad: Promise<unknown>[] = [
      createDefinition(db, { orgId: 'nope', app: 'crm' }, rule),
      createDefinition(db, { orgId: good.orgId, app: 'portal' as never }, rule),
      createDefinition(db, good, { ...rule, kind: 'Item Created' }),
      createDefinition(db, good, { ...rule, name: '' }),
      createDefinition(db, good, { ...rule, name: 'a\u0000b' }),
      createDefinition(db, good, { ...rule, match: 'Some' as never }),
      createDefinition(db, good, { ...rule, conditions: [{ field: 'a', comparator: 'like', value: 1 }] }),
      createDefinition(db, good, {
        ...rule,
        conditions: [{ field: 'a', comparator: 'dateIs', value: 'someday' }],
      }),
      createDefinition(db, good, { ...rule, actions: [{ type: 'Drop Table' }] }),
      createDefinition(db, good, { ...rule, actions: Array.from({ length: 26 }, () => ({ type: 'note' })) }),
      createDefinition(db, good, { ...rule, config: { blob: 'x'.repeat(70_000) } }),
      createDefinition(db, good, { ...rule, scope: { type: 'board', id: '' } }),
      claimRun(db, good, { definitionId: 'x', subject: { type: 'item', id: '1' }, dedupeKey: 'k' }),
      claimRun(db, good, { definitionId: randomUUID(), subject: { type: 'item', id: '1' }, dedupeKey: '' }),
      finishRun(db, good, randomUUID(), { status: 'claimed' as never }),
      listRuns(db, good, { limit: 0 }),
      removeDefinitions(db, good, ["1' or '1'='1"]),
      runWorkflows(
        { ...db, transaction: async () => undefined as never },
        good,
        { kind: 'k', subject: { type: 'item', id: '1' }, facts: {} },
        { handlers: {}, failure: 'sometimes' as never },
      ),
    ];
    for (const attempt of bad) await expect(attempt).rejects.toBeInstanceOf(WorkflowInputError);
    expect(calls).toHaveLength(0);
  });
});

describe('conditions', () => {
  const facts = {
    status: 'Won',
    amount: 1200,
    tags: ['rush', 'fragile'],
    owner: null,
    due: '2026-12-20',
    shippedAt: '2026-12-14T08:00:00Z',
    none: [],
  };
  const is = (field: string, comparator: (typeof COMPARATORS)[number], value?: unknown) =>
    evaluateCondition({ field, comparator, value: value as never }, facts, NOW);

  it('compares text without case, numbers as numbers, and empty as empty', () => {
    expect(is('status', 'equals', 'won')).toBe(true);
    expect(is('status', 'notEquals', 'lost')).toBe(true);
    expect(is('status', 'contains', 'o')).toBe(true);
    expect(is('status', 'startsWith', 'w')).toBe(true);
    expect(is('status', 'endsWith', 'x')).toBe(false);
    expect(is('amount', 'gt', 1000)).toBe(true);
    expect(is('amount', 'lte', '1200')).toBe(true);
    expect(is('amount', 'between', [1000, 1199])).toBe(false);
    expect(is('amount', 'gt', 'abc')).toBe(false);
    expect(is('owner', 'isEmpty')).toBe(true);
    expect(is('owner', 'in', ['Empty', 'ann'])).toBe(true);
    expect(is('missing', 'isNotEmpty')).toBe(false);
    expect(is('owner', 'notContains', 'a')).toBe(true);
  });

  it('matches a list fact when any element does, and a negative only when every element does', () => {
    expect(is('tags', 'equals', 'rush')).toBe(true);
    expect(is('tags', 'notEquals', 'rush')).toBe(false);
    expect(is('tags', 'notIn', ['cold'])).toBe(true);
    expect(is('none', 'isEmpty')).toBe(true);
    expect(is('none', 'equals', 'rush')).toBe(false);
  });

  it('reads relative dates against the time of the check, by day for a date and by instant for a time', () => {
    expect(is('due', 'dateIs', 'withinNext7d')).toBe(true);
    expect(is('due', 'dateIs', 'withinNext3d')).toBe(false);
    expect(is('due', 'dateIs', 'ahead5d')).toBe(true);
    expect(is('shippedAt', 'dateIs', 'last3d')).toBe(true);
    expect(is('shippedAt', 'dateIs', 'today')).toBe(false);
    expect(is('shippedAt', 'dateIs', 'custom:2026-12-14..2026-12-14')).toBe(true);
    expect(is('owner', 'dateIs', 'today')).toBe(false);
    expect(is('due', 'dateIs', 'whenever')).toBe(false);
  });

  it('reads only facts the app gave, never something every object has', () => {
    expect(is('constructor', 'isEmpty')).toBe(true);
    expect(is('__proto__', 'isNotEmpty')).toBe(false);
    expect(is('toString', 'contains', 'function')).toBe(false);
  });

  it('joins a list by All or Any, with one level of groups, and an empty list applies to all', () => {
    const won = { field: 'status', comparator: 'equals', value: 'won' } as const;
    const big = { field: 'amount', comparator: 'gt', value: 5000 } as const;
    const rush = { field: 'tags', comparator: 'in', value: ['rush'] } as const;
    expect(evaluateConditions([], facts)).toBe(true);
    expect(evaluateConditions(null, facts, 'Any')).toBe(true);
    expect(evaluateConditions([won, big], facts, 'All', NOW)).toBe(false);
    expect(evaluateConditions([won, big], facts, 'Any', NOW)).toBe(true);
    expect(evaluateConditions([won, { group: 'Any', conditions: [big, rush] }], facts, 'All', NOW)).toBe(
      true,
    );
    expect(evaluateConditions([big, { group: 'All', conditions: [won, rush] }], facts, 'Any', NOW)).toBe(
      true,
    );
  });

  it('says what is wrong with a list it cannot read, and reads back what it accepts', () => {
    const good = [
      { field: 'status', comparator: 'equals', value: 'won' },
      { group: 'Any', conditions: [{ field: 'owner', comparator: 'isEmpty' }] },
    ];
    expect(parseConditions(good)).toEqual(good);
    expect(parseConditions('x')).toBe('conditions must be a list');
    expect(parseConditions([{ field: '', comparator: 'equals' }])).toMatch(/needs a field/);
    expect(parseConditions([{ field: 'a', comparator: 'regex', value: '.*' }])).toMatch(/unknown comparator/);
    expect(parseConditions([{ field: 'a', comparator: 'equals', value: { $ne: 1 } }])).toMatch(
      /value must be/,
    );
    expect(parseConditions([{ group: 'Any', conditions: [] }])).toMatch(/at least one/);
    expect(parseConditions([{ group: 'Any', conditions: [{ group: 'All', conditions: [] }] }])).toMatch(
      /another group/,
    );
    const many = Array.from({ length: 51 }, () => ({ field: 'a', comparator: 'isEmpty' }));
    expect(parseConditions(many)).toMatch(/at most 50/);
  });
});

const withDb = !!process.env.DATABASE_URL || !!process.env.REQUIRE_DB || !!process.env.CI;

describe.skipIf(!withDb)('core.workflow_definitions and core.workflow_runs', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const db = drizzle(pool);
  afterAll(() => pool.end());

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  class Rollback extends Error {}
  /** Two organizations and one person, rolled back when the test ends. */
  async function world(
    run: (tx: Tx, ids: { orgA: string; orgB: string; ann: string }) => Promise<void>,
  ): Promise<void> {
    const ids = { orgA: randomUUID(), orgB: randomUUID(), ann: randomUUID() };
    await db
      .transaction(async (tx) => {
        for (const org of [ids.orgA, ids.orgB])
          await tx.execute(
            sql`insert into core.organization(id,name,slug,created_at) values(${org},'Rules',${org},now())`,
          );
        await tx.execute(
          sql`insert into core."user"(id,name,email,email_verified,created_at,updated_at) values(${ids.ann},'Person',${ids.ann + '@example.test'},true,now(),now())`,
        );
        // A scratch table the test actions write to, so "undone" is something a query can see.
        await tx.execute(sql`create temp table wf_marks (mark text not null) on commit drop`);
        await run(tx, ids);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  }
  const marks = async (tx: Tx): Promise<string[]> =>
    (await tx.execute<{ mark: string }>(sql`select mark from wf_marks order by mark`)).rows.map(
      (r) => r.mark,
    );
  const mark: ActionHandler<Tx> = async (tx, ctx) => {
    await tx.execute(sql`insert into wf_marks values (${String(ctx.params.mark)})`);
    return { applied: true, message: `marked ${String(ctx.params.mark)}` };
  };
  const fail: ActionHandler<Tx> = async (tx) => {
    await tx.execute(sql`insert into wf_marks values ('from the failed action')`);
    throw new Error('The warehouse is closed.');
  };
  const nothing: ActionHandler<Tx> = async () => ({ applied: false });
  const handlers = { mark, fail, nothing };
  const item = { type: 'item', id: 'i-1', title: 'Item one' };

  it('saves a rule, reads it back, changes it with a new version, and puts it away', () =>
    world(async (tx, { orgA, ann }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const made = await createDefinition(tx, crm, {
        kind: 'status_changed',
        name: 'Tell the owner',
        scope: { type: 'board', id: 'b-1' },
        match: 'Any',
        conditions: [{ field: 'status', comparator: 'equals', value: 'won' }],
        actions: [{ type: 'notify', params: { to: 'owner' } }, { type: 'archive_item' }],
        config: { colour: 'green' },
        sequence: 5,
        stopProcessing: true,
        createdBy: ann,
      });
      expect(made).toMatchObject({
        kind: 'status_changed',
        name: 'Tell the owner',
        scope: { type: 'board', id: 'b-1' },
        match: 'Any',
        conditions: [{ field: 'status', comparator: 'equals', value: 'won' }],
        actions: [
          { type: 'notify', params: { to: 'owner' } },
          { type: 'archive_item', params: {} },
        ],
        config: { colour: 'green' },
        enabled: true,
        sequence: 5,
        stopProcessing: true,
        version: 1,
        createdBy: ann,
        deletedAt: null,
      });
      expect(await getDefinition(tx, crm, made.id)).toEqual(made);

      const changed = await updateDefinition(tx, crm, made.id, { name: 'Tell everyone', enabled: false });
      expect(changed).toMatchObject({
        name: 'Tell everyone',
        enabled: false,
        version: 2,
        match: 'Any',
        sequence: 5,
      });
      // Someone working from the old version is told no, and nothing changes.
      expect(await updateDefinition(tx, crm, made.id, { name: 'Late' }, { expectedVersion: 1 })).toBeNull();
      expect(
        await updateDefinition(tx, crm, made.id, { name: 'On time' }, { expectedVersion: 2 }),
      ).toMatchObject({
        name: 'On time',
        version: 3,
      });

      expect(await removeDefinitions(tx, crm, [made.id])).toEqual([made.id]);
      expect(await getDefinition(tx, crm, made.id)).toBeNull();
      expect(await getDefinition(tx, crm, made.id, { includeDeleted: true })).toMatchObject({ id: made.id });
      expect(await updateDefinition(tx, crm, made.id, { name: 'Gone' })).toBeNull();
      expect(await removeDefinitions(tx, crm, [made.id])).toEqual([]);
    }));

  it('keeps an id the app already gave a rule, and its start date', () =>
    world(async (tx, { orgA }) => {
      const id = randomUUID();
      const since = new Date('2026-11-01T00:00:00Z');
      const made = await createDefinition(
        tx,
        { orgId: orgA, app: 'projects' },
        { id, kind: 'crm_deal_won', name: 'Deals', since },
      );
      expect(made.id).toBe(id);
      expect(made.since).toEqual(since);
      expect(made.lastCheckedAt).toBeNull();
      await markChecked(tx, { orgId: orgA, app: 'projects' }, [id]);
      expect((await getDefinition(tx, { orgId: orgA, app: 'projects' }, id))?.lastCheckedAt).toBeInstanceOf(
        Date,
      );
    }));

  it('lists rules in the order they run, by kind, by the record they belong to, and only the enabled when asked', () =>
    world(async (tx, { orgA }) => {
      const wms = { orgId: orgA, app: 'wms' } as const;
      const mk = (name: string, extra: object = {}) =>
        createDefinition(tx, wms, { kind: 'order_created', name, ...extra });
      await mk('third', { sequence: 3 });
      await mk('first', { sequence: 1, scope: { type: 'warehouse', id: 'w-1' } });
      await mk('second', { sequence: 2, enabled: false });
      await mk('other warehouse', { scope: { type: 'warehouse', id: 'w-2' } });
      await mk('other kind', { kind: 'order_shipped' });
      const names = async (filter: Parameters<typeof listDefinitions>[2]) =>
        (await listDefinitions(tx, wms, filter)).map((d) => d.name);
      expect(await names({ kinds: ['order_created'] })).toEqual([
        'other warehouse',
        'first',
        'second',
        'third',
      ]);
      expect(await names({ kinds: ['order_created'], scope: null })).toEqual(['second', 'third']);
      expect(await names({ scope: { type: 'warehouse', id: 'w-1' } })).toEqual(['first']);
      expect(
        await names({
          kinds: ['order_created'],
          scope: { type: 'warehouse', id: 'w-1' },
          withOrgWide: true,
          enabledOnly: true,
        }),
      ).toEqual(['first', 'third']);
      expect(await removeScopeDefinitions(tx, wms, { type: 'warehouse', id: 'w-2' })).toBe(1);
      expect(await names({})).toEqual(['other kind', 'first', 'second', 'third']);
    }));

  it('never shows or changes a rule of another organization or another app', () =>
    world(async (tx, { orgA, orgB }) => {
      const mine = { orgId: orgA, app: 'crm' } as const;
      const rule = await createDefinition(tx, mine, {
        kind: 'item_created',
        name: 'Mine',
        actions: [{ type: 'mark', params: { mark: 'ran' } }],
      });
      for (const other of [
        { orgId: orgB, app: 'crm' },
        { orgId: orgA, app: 'projects' },
      ] as const) {
        expect(await getDefinition(tx, other, rule.id)).toBeNull();
        expect(await listDefinitions(tx, other)).toEqual([]);
        expect(await updateDefinition(tx, other, rule.id, { name: 'Theirs' })).toBeNull();
        expect(await removeDefinitions(tx, other, [rule.id])).toEqual([]);
        expect(
          await claimRun(tx, other, { definitionId: rule.id, subject: item, dedupeKey: 'k' }),
        ).toBeNull();
        expect(
          await recordRun(tx, other, { definitionId: rule.id, subject: item, status: 'done' }),
        ).toBeNull();
        const report = await runWorkflows(
          tx,
          other,
          { kind: 'item_created', subject: item, facts: {} },
          { handlers, failure: 'continue' },
        );
        expect(report.rules).toEqual([]);
      }
      const runId = await recordRun(tx, mine, { definitionId: rule.id, subject: item, status: 'done' });
      for (const other of [
        { orgId: orgB, app: 'crm' },
        { orgId: orgA, app: 'projects' },
      ] as const) {
        expect(await listRuns(tx, other)).toEqual([]);
        expect(await countRuns(tx, other, [rule.id], ['done'])).toEqual(new Map());
        expect(await releaseRuns(tx, other, [runId!])).toBe(0);
      }
      expect(await getDefinition(tx, mine, rule.id)).toMatchObject({ name: 'Mine' });
      expect(await marks(tx)).toEqual([]);
      expect(await listRuns(tx, mine)).toHaveLength(1);
    }));

  it('lets a rule meet a record once: the second claim gets nothing until the run is forgotten', () =>
    world(async (tx, { orgA, ann }) => {
      const pm = { orgId: orgA, app: 'projects' } as const;
      const rule = await createDefinition(tx, pm, { kind: 'crm_deal_won', name: 'Deals' });
      const claim = () =>
        claimRun(tx, pm, {
          definitionId: rule.id,
          subject: { type: 'crm_item', id: 'deal-9', title: 'Big deal' },
          dedupeKey: 'crm_item:deal-9',
          actorId: ann,
        });
      const first = await claim();
      expect(first).toEqual(expect.any(String));
      expect(await claim()).toBeNull();
      // A run still being worked on is not forgotten.
      expect(await releaseRuns(tx, pm, [first!])).toBe(0);
      expect(
        await finishRun(tx, pm, first!, {
          status: 'done',
          message: 'Made a project.',
          result: { url: '/p/1' },
        }),
      ).toBe(true);
      // A finished run is not finished twice.
      expect(await finishRun(tx, pm, first!, { status: 'failed' })).toBe(false);
      expect(await claim()).toBeNull();
      expect(await listRuns(tx, pm, { definitionIds: [rule.id] })).toMatchObject([
        {
          id: first,
          status: 'done',
          message: 'Made a project.',
          result: { url: '/p/1' },
          subject: { type: 'crm_item', id: 'deal-9' },
          subjectTitle: 'Big deal',
          dedupeKey: 'crm_item:deal-9',
          actorId: ann,
        },
      ]);
      expect(await countRuns(tx, pm, [rule.id], ['done'])).toEqual(new Map([[rule.id, 1]]));
      expect(await countRuns(tx, pm, [rule.id], ['failed'])).toEqual(new Map());
      expect(await releaseRuns(tx, pm, [first!])).toBe(1);
      expect(await claim()).toEqual(expect.any(String));
    }));

  it('makes "once" a fact of the table: a second row with the same key is refused', () =>
    world(async (tx, { orgA }) => {
      const pm = { orgId: orgA, app: 'projects' } as const;
      const rule = await createDefinition(tx, pm, { kind: 'crm_deal_won', name: 'Deals' });
      await claimRun(tx, pm, { definitionId: rule.id, subject: item, dedupeKey: 'k' });
      const again = tx.transaction((inner) =>
        inner.execute(sql`insert into core.workflow_runs (org_id, app, definition_id, subject_type, subject_id, dedupe_key, status)
          values (${orgA}::uuid, 'projects', ${rule.id}::uuid, 'item', 'i-1', 'k', 'done')`),
      );
      await expect(again).rejects.toThrow();
      // A run cannot name a rule of another app.
      const wrongApp = tx.transaction((inner) =>
        inner.execute(sql`insert into core.workflow_runs (org_id, app, definition_id, subject_type, subject_id, status)
          values (${orgA}::uuid, 'crm', ${rule.id}::uuid, 'item', 'i-1', 'done')`),
      );
      await expect(wrongApp).rejects.toThrow();
      // A rule put away takes no new run.
      await removeDefinitions(tx, pm, [rule.id]);
      expect(await claimRun(tx, pm, { definitionId: rule.id, subject: item, dedupeKey: 'k2' })).toBeNull();
      expect(await recordRun(tx, pm, { definitionId: rule.id, subject: item, status: 'done' })).toBeNull();
      // A run cannot name a rule of another organization.
      const wrongOrg = tx.transaction((inner) =>
        inner.execute(sql`insert into core.workflow_runs (org_id, app, definition_id, subject_type, subject_id, status)
          values (${randomUUID()}::uuid, 'projects', ${rule.id}::uuid, 'item', 'i-1', 'done')`),
      );
      await expect(wrongOrg).rejects.toThrow();
    }));

  it('runs the rules a record meets, in order, logs each, and stops after a rule that says so', () =>
    world(async (tx, { orgA, ann }) => {
      const wms = { orgId: orgA, app: 'wms' } as const;
      const mk = (name: string, sequence: number, extra: object = {}) =>
        createDefinition(tx, wms, {
          kind: 'order_created',
          name,
          sequence,
          actions: [{ type: 'mark', params: { mark: name } }],
          ...extra,
        });
      await mk('a small', 1, { conditions: [{ field: 'qty', comparator: 'lt', value: 5 }] });
      const big = await mk('b big', 2, {
        conditions: [{ field: 'qty', comparator: 'gte', value: 5 }],
        stopProcessing: true,
      });
      await mk('c never', 3);
      await mk('d off', 0, { enabled: false });
      await mk('e other warehouse', 0, { scope: { type: 'warehouse', id: 'w-2' } });
      const report = await runWorkflows(
        tx,
        wms,
        {
          kind: 'order_created',
          scope: { type: 'warehouse', id: 'w-1' },
          subject: item,
          facts: { qty: 9 },
          actorId: ann,
        },
        { handlers, failure: 'continue', logNoMatch: true },
      );
      expect(report.rules).toMatchObject([
        { definitionId: big.id, name: 'b big', status: 'done', message: 'marked b big' },
      ]);
      expect(report.halted).toBeNull();
      expect(report.chain).toEqual([big.id]);
      expect(await marks(tx)).toEqual(['b big']);
      const log = await listRuns(tx, wms);
      expect(log.map((r) => r.status).sort()).toEqual(['done', 'no_match']);
      expect(log.find((r) => r.status === 'done')).toMatchObject({
        definitionId: big.id,
        actorId: ann,
        subjectTitle: 'Item one',
        depth: 0,
      });
    }));

  it('undoes only the failed action and carries on (continue)', () =>
    world(async (tx, { orgA }) => {
      const wms = { orgId: orgA, app: 'wms' } as const;
      await createDefinition(tx, wms, {
        kind: 'k',
        name: 'Rule',
        actions: [
          { type: 'mark', params: { mark: 'one' } },
          { type: 'fail' },
          { type: 'mark', params: { mark: 'three' } },
        ],
      });
      const report = await runWorkflows(
        tx,
        wms,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'continue' },
      );
      expect(report.rules[0]).toMatchObject({ status: 'failed', message: 'The warehouse is closed.' });
      expect(report.rules[0]!.actions.map((a) => [a.type, a.applied, a.failed])).toEqual([
        ['mark', true, false],
        ['fail', false, true],
        ['mark', true, false],
      ]);
      expect(await marks(tx)).toEqual(['one', 'three']);
      expect((await listRuns(tx, wms))[0]).toMatchObject({
        status: 'failed',
        message: 'The warehouse is closed.',
      });
    }));

  it('keeps the earlier actions and runs none after the failed one (stop)', () =>
    world(async (tx, { orgA }) => {
      const pm = { orgId: orgA, app: 'projects' } as const;
      await createDefinition(tx, pm, {
        kind: 'k',
        name: 'Rule',
        actions: [
          { type: 'mark', params: { mark: 'one' } },
          { type: 'fail' },
          { type: 'mark', params: { mark: 'three' } },
        ],
      });
      const report = await runWorkflows(
        tx,
        pm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'stop' },
      );
      expect(report.rules[0]!.actions.map((a) => a.type)).toEqual(['mark', 'fail']);
      expect(report.rules[0]!.status).toBe('failed');
      expect(await marks(tx)).toEqual(['one']);
    }));

  it('undoes every action of the rule, keeps the log, and still runs the next rule (rollback)', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Breaks',
        sequence: 1,
        actions: [{ type: 'mark', params: { mark: 'one' } }, { type: 'fail' }],
      });
      await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Works',
        sequence: 2,
        actions: [{ type: 'mark', params: { mark: 'two' } }],
      });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'rollback' },
      );
      expect(report.rules.map((r) => [r.name, r.status])).toEqual([
        ['Breaks', 'failed'],
        ['Works', 'done'],
      ]);
      expect(report.rules[0]!.actions.map((a) => [a.applied, a.failed])).toEqual([
        [false, false],
        [false, true],
      ]);
      expect(await marks(tx)).toEqual(['two']);
      expect(await listRuns(tx, crm)).toHaveLength(2);
    }));

  it('keeps what an action hands back, and fails a rule whose transaction is refused at the end', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const make: ActionHandler<Tx> = async () => ({ applied: true, result: { recordId: 'r-1' } });
      await createDefinition(tx, crm, { kind: 'k', name: 'Makes', actions: [{ type: 'make' }] });
      const event = { kind: 'k', subject: item, facts: {} };
      const kept = await runWorkflows(tx, crm, event, { handlers: { make }, failure: 'rollback' });
      expect(kept.rules[0]!.actions[0]!.result).toEqual({ recordId: 'r-1' });
      expect((await listRuns(tx, crm))[0]!.result).toMatchObject({
        actions: [{ result: { recordId: 'r-1' } }],
      });

      // The handlers all return, then the transaction itself is refused (a deferred constraint, say).
      const refusing = {
        execute: (query: Parameters<Tx['execute']>[0]) => tx.execute(query),
        transaction: <T>(fn: (inner: Tx) => Promise<T>): Promise<T> =>
          tx.transaction(async (inner) => {
            await fn(inner);
            throw new Error('refused at the end');
          }),
      } as unknown as Tx;
      const refused = await runWorkflows(refusing, crm, event, { handlers: { make }, failure: 'rollback' });
      expect(refused.rules[0]!.status).toBe('failed');
      expect(refused.rules[0]!.message).toBe('refused at the end');
      expect(refused.rules[0]!.actions).toEqual([
        { type: 'make', applied: false, failed: true, message: 'refused at the end' },
      ]);
    }));

  it('ends the run when an action hands back more than the log holds, or something the database refuses', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const big: ActionHandler<Tx> = async () => ({ applied: true, result: { blob: 'x'.repeat(100_000) } });
      const odd: ActionHandler<Tx> = async () => ({ applied: true, result: { count: BigInt(10) } });
      // A NUL and half a surrogate pair: the database takes neither, in text or in JSON.
      const raw: ActionHandler<Tx> = async () => ({
        applied: true,
        message: 'Sent\u0000 it\uD83D',
        result: { note: 'a\u0000b\uDC00' },
      });
      await createDefinition(tx, crm, { kind: 'big', name: 'Big', actions: [{ type: 'big' }] });
      await createDefinition(tx, crm, { kind: 'odd', name: 'Odd', actions: [{ type: 'odd' }] });
      await createDefinition(tx, crm, { kind: 'raw', name: 'Raw', actions: [{ type: 'raw' }] });
      const text = await runWorkflows(
        tx,
        crm,
        { kind: 'raw', subject: item, facts: {}, dedupeKey: 'raw:i-1' },
        { handlers: { raw }, failure: 'stop' },
      );
      expect(text.rules[0]).toMatchObject({ status: 'done', message: 'Sent it\uFFFD' });
      expect(await listRuns(tx, crm)).toMatchObject([
        { status: 'done', message: 'Sent it\uFFFD', result: { actions: [{ result: { note: 'ab\uFFFD' } }] } },
      ]);
      for (const kind of ['big', 'odd']) {
        const ran = await runWorkflows(
          tx,
          crm,
          { kind, subject: item, facts: {}, dedupeKey: `${kind}:i-1` },
          { handlers: { big, odd }, failure: 'stop' },
        );
        expect(ran.rules[0]!.status).toBe('done');
      }
      const all = await listRuns(tx, crm);
      expect(all.map((r) => r.status)).toEqual(['done', 'done', 'done']);
      const runs = all.filter((r) => r.dedupeKey !== 'raw:i-1');
      for (const run of runs)
        expect(run.result).toMatchObject({ truncated: true, actions: [{ applied: true, failed: false }] });
      expect(JSON.stringify(runs)).not.toContain('xxxx');
    }));

  it('fails a rule whose action the app has no handler for, and one named like something every object has', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Unknown',
        actions: [{ type: 'send_fax' }, { type: 'constructor' }],
      });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'continue' },
      );
      expect(report.rules[0]!.actions).toMatchObject([
        { type: 'send_fax', failed: true, message: 'No handler for action "send_fax".' },
        { type: 'constructor', failed: true },
      ]);
    }));

  it('never copies a database error into the log, and tells an action when it is a dry run', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const flags: boolean[] = [];
      const broken: ActionHandler<Tx> = async (inner, ctx) => {
        flags.push(ctx.dryRun);
        await inner.execute(sql`select ${'a secret value'}::int`);
        return { applied: true };
      };
      await createDefinition(tx, crm, { kind: 'k', name: 'Rule', actions: [{ type: 'broken' }] });
      const event = { kind: 'k', subject: { type: 'item', id: 'i-1', title: 'A\u0000 title' }, facts: {} };
      const dry = await runWorkflows(tx, crm, event, {
        handlers: { broken },
        failure: 'continue',
        dryRun: true,
      });
      const real = await runWorkflows(tx, crm, event, { handlers: { broken }, failure: 'continue' });
      expect(flags).toEqual([true, false]);
      for (const report of [dry, real]) expect(report.rules[0]!.message).toBe('A database statement failed.');
      const log = await listRuns(tx, crm);
      expect(JSON.stringify(log)).not.toContain('secret');
      expect(log[0]!.subjectTitle).toBe('A title');
    }));

  it('logs a rule that had nothing to do as skipped', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      await createDefinition(tx, crm, { kind: 'k', name: 'Idle', actions: [{ type: 'nothing' }] });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'continue' },
      );
      expect(report.rules[0]!.status).toBe('skipped');
    }));

  it('stops rules from setting each other off without end: never twice in a chain, never past the depth', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const seen: number[] = [];
      // Each action changes the record again, which is the same kind of event one level deeper.
      const again: ActionHandler<Tx> = async (inner, ctx) => {
        seen.push(ctx.depth);
        await runWorkflows(
          inner,
          crm,
          { kind: 'k', subject: item, facts: {}, depth: ctx.depth + 1, chain: ctx.chain },
          { handlers: { again }, failure: 'continue' },
        );
        return { applied: true };
      };
      const one = await createDefinition(tx, crm, {
        kind: 'k',
        name: 'One',
        sequence: 1,
        actions: [{ type: 'again' }],
      });
      const two = await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Two',
        sequence: 2,
        actions: [{ type: 'again' }],
      });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers: { again }, failure: 'continue' },
      );
      // One runs, sets off Two (One is in the chain), Two sets off nothing; then Two runs for the first event.
      expect(seen).toEqual([0, 1, 0]);
      expect(report.rules.map((r) => r.definitionId)).toEqual([one.id, two.id]);

      // Without a chain, the depth alone ends it.
      seen.length = 0;
      const deep: ActionHandler<Tx> = async (inner, ctx) => {
        seen.push(ctx.depth);
        await runWorkflows(
          inner,
          crm,
          { kind: 'k', subject: item, facts: {}, depth: ctx.depth + 1 },
          { handlers: { again: deep }, failure: 'continue', maxDepth: 2 },
        );
        return { applied: true };
      };
      await removeDefinitions(tx, crm, [two.id]);
      await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers: { again: deep }, failure: 'continue', maxDepth: 2 },
      );
      expect(seen).toEqual([0, 1, 2]);
      const past = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {}, depth: 4 },
        { handlers, failure: 'continue' },
      );
      expect(past).toMatchObject({ rules: [], halted: 'depth' });
    }));

  it('runs at most the allowed number of rules for one event, and says it stopped', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      for (const n of [1, 2, 3])
        await createDefinition(tx, crm, {
          kind: 'k',
          name: `Rule ${n}`,
          sequence: n,
          actions: [{ type: 'mark', params: { mark: `m${n}` } }],
        });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'continue', maxRuns: 2 },
      );
      expect(report.rules).toHaveLength(2);
      expect(report.halted).toBe('run_cap');
      expect(await marks(tx)).toEqual(['m1', 'm2']);
    }));

  it('runs a rule once per record when the event carries a key, and skips rules the app does not allow', () =>
    world(async (tx, { orgA }) => {
      const pm = { orgId: orgA, app: 'projects' } as const;
      const ok = await createDefinition(tx, pm, {
        kind: 'k',
        name: 'Allowed',
        actions: [{ type: 'mark', params: { mark: 'ok' } }],
      });
      const no = await createDefinition(tx, pm, {
        kind: 'k',
        name: 'Not allowed',
        actions: [{ type: 'mark', params: { mark: 'no' } }],
      });
      const fire = () =>
        runWorkflows(
          tx,
          pm,
          { kind: 'k', subject: item, facts: {}, dedupeKey: 'item:i-1' },
          { handlers, failure: 'stop', allow: (d) => d.id !== no.id },
        );
      expect((await fire()).rules.map((r) => r.definitionId)).toEqual([ok.id]);
      expect((await fire()).rules).toEqual([]);
      expect(await marks(tx)).toEqual(['ok']);
      expect(await listRuns(tx, pm)).toMatchObject([
        { definitionId: ok.id, status: 'done', dedupeKey: 'item:i-1' },
      ]);
    }));

  it('shows what a rule would do and leaves nothing behind (dry run)', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Rule',
        actions: [{ type: 'mark', params: { mark: 'tried' } }],
      });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {}, dedupeKey: 'once' },
        { handlers, failure: 'continue', dryRun: true },
      );
      expect(report.rules).toMatchObject([{ status: 'done', message: 'marked tried' }]);
      expect(await marks(tx)).toEqual([]);
      expect(await listRuns(tx, crm)).toEqual([]);
      // The key was not used up either.
      const real = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {}, dedupeKey: 'once' },
        { handlers, failure: 'continue' },
      );
      expect(real.rules).toHaveLength(1);
    }));

  it('treats a stored rule it cannot read as off, and never throws on the read', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const rule = await createDefinition(tx, crm, {
        kind: 'k',
        name: 'Old',
        actions: [{ type: 'mark', params: { mark: 'x' } }],
      });
      await tx.execute(
        sql`update core.workflow_definitions set conditions = '[{"field":"a","comparator":"regex"}]'::jsonb where id = ${rule.id}::uuid`,
      );
      expect(await getDefinition(tx, crm, rule.id)).toMatchObject({
        enabled: false,
        conditions: [],
        actions: [],
      });
      const report = await runWorkflows(
        tx,
        crm,
        { kind: 'k', subject: item, facts: {} },
        { handlers, failure: 'continue' },
      );
      expect(report.rules).toEqual([]);
      expect(await marks(tx)).toEqual([]);
    }));

  it('takes its runs with a rule that is deleted for good, and both with the organization', () =>
    world(async (tx, { orgA }) => {
      const crm = { orgId: orgA, app: 'crm' } as const;
      const rule = await createDefinition(tx, crm, { kind: 'k', name: 'Rule' });
      await recordRun(tx, crm, { definitionId: rule.id, subject: item, status: 'done' });
      const total = async (table: 'workflow_definitions' | 'workflow_runs') =>
        Number(
          (
            await tx.execute<{ n: number }>(
              sql`select count(*)::int as n from core.${sql.raw(table)} where org_id = ${orgA}::uuid`,
            )
          ).rows[0]!.n,
        );
      expect([await total('workflow_definitions'), await total('workflow_runs')]).toEqual([1, 1]);
      await tx.execute(sql`delete from core.organization where id = ${orgA}::uuid`);
      expect([await total('workflow_definitions'), await total('workflow_runs')]).toEqual([0, 0]);
    }));

  it('gives a role nothing until its app grants it, and then only its organization', () =>
    world(async (tx, { orgA, orgB }) => {
      const a = await createDefinition(tx, { orgId: orgA, app: 'projects' }, { kind: 'k', name: 'A' });
      const b = await createDefinition(tx, { orgId: orgB, app: 'projects' }, { kind: 'k', name: 'B' });
      await recordRun(
        tx,
        { orgId: orgB, app: 'projects' },
        { definitionId: b.id, subject: item, status: 'done' },
      );
      const hasRole =
        (await tx.execute(sql`select 1 from pg_roles where rolname = 'pm_app'`)).rows.length === 1;
      if (!hasRole) return;
      const asProjects = async <T>(org: string, run: (inner: Tx) => Promise<T>): Promise<T | 'denied'> => {
        try {
          return await tx.transaction(async (inner) => {
            await inner.execute(sql`set local role pm_app`);
            await inner.execute(sql`select set_config('pm.org_id', ${org}, true)`);
            const result = await run(inner);
            // SET LOCAL outlives a savepoint that is released, so hand the role back here.
            await inner.execute(sql`reset role`);
            return result;
          });
        } catch (error) {
          if (
            /permission denied|row-level security/.test(String((error as { cause?: unknown }).cause ?? error))
          )
            return 'denied';
          throw error;
        }
      };
      const mineA = { orgId: orgA, app: 'projects' } as const;
      const theirs = { orgId: orgB, app: 'projects' } as const;
      // No grant: nothing at all.
      expect(await asProjects(orgA, (inner) => getDefinition(inner, mineA, a.id))).toBe('denied');
      expect(await asProjects(orgA, (inner) => listRuns(inner, mineA))).toBe('denied');
      // A grant and a policy that forgets the organization: the lock still holds. The tenant guard
      // scripts take the schema from this role, so the grant an adopting app makes includes it.
      await tx.execute(sql`grant usage on schema core to pm_app`);
      for (const table of ['workflow_definitions', 'workflow_runs'] as const) {
        await tx.execute(sql`grant select, insert, update, delete on core.${sql.raw(table)} to pm_app`);
        await tx.execute(
          sql`create policy test_loose on core.${sql.raw(table)} for all to pm_app using (true) with check (true)`,
        );
      }
      expect(await asProjects(orgA, (inner) => getDefinition(inner, mineA, a.id))).toMatchObject({
        id: a.id,
      });
      expect(await asProjects(orgA, (inner) => getDefinition(inner, theirs, b.id))).toBeNull();
      expect(await asProjects(orgA, (inner) => listRuns(inner, theirs))).toEqual([]);
      expect(
        await asProjects(orgA, (inner) => updateDefinition(inner, theirs, b.id, { name: 'Taken' })),
      ).toBeNull();
      expect(
        await asProjects(orgA, (inner) => createDefinition(inner, theirs, { kind: 'k', name: 'Planted' })),
      ).toBe('denied');
      expect(
        await asProjects(orgA, (inner) =>
          recordRun(inner, theirs, { definitionId: b.id, subject: item, status: 'done' }),
        ),
      ).toBeNull();
      // With no organization set, nothing.
      expect(await asProjects('', (inner) => listDefinitions(inner, mineA))).toEqual([]);
      expect(await getDefinition(tx, theirs, b.id)).toMatchObject({ name: 'B' });
    }));
});
