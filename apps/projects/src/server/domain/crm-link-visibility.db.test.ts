/**
 * F-195, F-199 and F-200 (OR-126): a stored link keeps a copy of the CRM record's name, stage and
 * address. Everyone who can open the task or project sees that the link is there. Only people the
 * CRM would show the record to see the copy; others read "CRM record", wherever the link is read.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { linkRecords } from '@kitstak/db/record-links';
import { createTaskFromExternal } from '@kitstak/pm-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { unzip } from '@/test/unzip';
import { db } from '@/server/db';
import type { DomainContext } from './_shared';
import { crmNameReaders } from '@/server/integrations/crm-viewer';
import { customerPulse } from '@/server/integrations/customer-pulse';
import { drainIntegrationEvents } from '@/server/integrations/events';
import { listRecordTriggers } from '@/server/integrations/record-triggers';
import { listProjectActivity, listTaskActivity } from './activity';
import { createAutomation } from './automations';
import { sweepAutomations } from './automation-sweep';
import { exportEverything } from './export-everything';
import { addLink, listLinks, listProjectTaskLinks, refreshLinks, removeLink } from './links';
import { shared } from './programs/_program';
import { createFixtureProgram } from './programs/fixture';
import { listRecordLinksFor } from './programs/links';
import { getProgramDetail, listPrograms } from './programs/programs';
import { createProject } from './projects';
import { createTask, getTaskDetail } from './tasks';

const from = vi.hoisted(() => ({ address: null as string | null }));
vi.mock('@kitstak/auth/request-address', () => ({ requestAddress: async () => from.address }));

const ready = await databaseReady([
  'pm.projects',
  'pm.program_variants',
  'core.record_links',
  'crm.items',
  'crm.board_members',
  'core.entitlements',
]);

describe.skipIf(!ready)('stored CRM links in Projects', () => {
  let org: TestOrg;
  let owner: DomainContext, member: DomainContext, onBoard: DomainContext;
  let projectId = '';
  let taskId = '';
  let programId = '';
  const workspace = randomUUID();
  const crm = { hidden: randomUUID(), hiddenAccount: randomUUID(), open: randomUUID() };
  const boards = { deals: randomUUID(), accounts: randomUUID(), open: randomUUID() };
  const SECRET = 'Quiet takeover';

  const item = async (boardId: string, kind: string, privacy: string, id: string, name: string) => {
    const group = randomUUID();
    await org.query(
      "insert into crm.boards(id,org_id,workspace_id,name,kind,position,privacy) values($1,$2,$3,$4,$5,'a0',$6)",
      [boardId, org.orgId, workspace, `${kind} ${privacy}`, kind, privacy],
    );
    await org.query(
      "insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Open','a0')",
      [group, org.orgId, boardId],
    );
    await org.query(
      `insert into crm.items(id,org_id,board_id,group_id,name,position,"values") values($1,$2,$3,$4,$5,'a0','{}'::jsonb)`,
      [id, org.orgId, boardId, group, name],
    );
  };
  /** Everything a reader is given about the links of the project, its task and the program. */
  const reads = async (ctx: DomainContext) => ({
    project: await listLinks(ctx, { projectId }),
    task: await listLinks(ctx, { taskId }),
    board: await listProjectTaskLinks(ctx, projectId),
    page: (await getTaskDetail(ctx, taskId)).links,
    projectPanel: await listRecordLinksFor(ctx, { type: 'pm_project', id: projectId }),
    panel: await listRecordLinksFor(ctx, { type: 'pm_program', id: programId }),
    program: (await getProgramDetail(ctx, 'MINE')).links,
    projectHistory: (await listProjectActivity(ctx, projectId)).items,
    taskHistory: (await listTaskActivity(ctx, taskId)).items,
  });
  /** The files of the export of everything, as this person downloads them. */
  const exported = async (ctx: DomainContext) =>
    unzip(new Uint8Array(await new Response((await exportEverything({ ...ctx })).body).arrayBuffer()));
  type Shown = {
    readonly id: string;
    readonly targetId?: string;
    readonly title: string | null;
    readonly status: string | null;
    readonly url: string | null;
  };
  /** Each linked record once, with the name this reader is given for it. */
  const names = (links: readonly Shown[]) =>
    Object.fromEntries(links.map((link) => [link.targetId ?? link.id, link.title]));
  /** The links that show nothing but that they are there. */
  const bare = (links: readonly Shown[]) => [
    ...new Set(
      links
        .filter((link) => link.title === 'CRM record' && link.status === null && link.url === null)
        .map((link) => link.targetId ?? link.id),
    ),
  ];
  const all = () => ({
    [crm.hidden]: `${SECRET} deal`,
    [crm.hiddenAccount]: `${SECRET} account`,
    [crm.open]: 'Spring order',
  });
  const some = () => ({ ...all(), [crm.hidden]: 'CRM record', [crm.hiddenAccount]: 'CRM record' });
  const none = () => ({ ...some(), [crm.open]: 'CRM record' });
  const linksOf = (seen: Awaited<ReturnType<typeof reads>>): readonly (readonly Shown[])[] => [
    seen.project,
    seen.task,
    seen.board,
    seen.page,
    seen.projectPanel,
    seen.panel,
  ];

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('crm-link-reads');
    owner = await org.member('owner');
    member = await org.member('member');
    onBoard = await org.member('member', 'Deal team');
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values($1,'projects','active','manual'),($1,'crm','active','manual')",
      [org.orgId],
    );
    await org.query("insert into crm.workspaces(id,org_id,name,position) values($1,$2,'Sales','a0')", [
      workspace,
      org.orgId,
    ]);
    await item(boards.deals, 'deals', 'private', crm.hidden, `${SECRET} deal`);
    await item(boards.accounts, 'accounts', 'private', crm.hiddenAccount, `${SECRET} account`);
    await item(boards.open, 'deals', 'main', crm.open, 'Spring order');
    for (const board of [boards.deals, boards.accounts])
      await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        org.orgId,
        board,
        onBoard.userId,
      ]);
    projectId = (await createProject(owner, { name: 'Open work', key: 'OPEN' })).id;
    taskId = (await createTask(owner, { projectId, title: 'Call them' })).id;
    await createFixtureProgram(owner, { key: 'MINE', startDate: '2026-01-05', withSchedule: false });
    programId = (
      await org.query<{ id: string }>("select id from pm.projects where org_id = $1 and key = 'MINE'", [
        org.orgId,
      ])
    )[0]!.id;
    for (const at of [{ projectId }, { taskId }]) {
      await addLink(owner, { ...at, targetType: 'crm_item', targetId: crm.hidden });
      await addLink(owner, { ...at, targetType: 'crm_account', targetId: crm.hiddenAccount });
      await addLink(owner, { ...at, targetType: 'crm_item', targetId: crm.open });
    }
    for (const [type, id, title] of [
      ['crm_deal', crm.hidden, `${SECRET} deal`],
      ['crm_account', crm.hiddenAccount, `${SECRET} account`],
      ['crm_deal', crm.open, 'Spring order'],
    ] as const)
      await linkRecords(shared(db), {
        orgId: org.orgId,
        createdBy: owner.userId,
        from: { type: 'pm_program', id: programId },
        to: { type, id },
        relation: 'related',
        cache: { title, status: 'Won', url: `/item/${id}` },
      });
    // A program whose client is the private account, and a task the CRM made from the private deal.
    await createFixtureProgram(owner, { key: 'CLNT', startDate: '2026-01-05', withSchedule: false });
    const [client] = await org.query<{ id: string }>(
      "select id from pm.projects where org_id = $1 and key = 'CLNT'",
      [org.orgId],
    );
    await linkRecords(shared(db), {
      orgId: org.orgId,
      createdBy: owner.userId,
      from: { type: 'pm_program', id: client!.id },
      to: { type: 'crm_account', id: crm.hiddenAccount },
      relation: 'belongs_to',
      cache: { title: `${SECRET} account` },
    });
    await createTaskFromExternal(
      db,
      { orgId: org.orgId, userId: owner.userId },
      {
        source: 'crm',
        projectId,
        title: 'Prepare the papers',
        link: { type: 'crm_item', id: crm.hidden, title: `${SECRET} deal` },
      },
      { projectsUrl: 'http://localhost' },
    );
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it.each([
    ['the owner', () => owner],
    ['a member of the private boards', () => onBoard],
  ])('names every linked record to %s', async (_who, who) => {
    const seen = await reads({ ...who() });
    for (const list of linksOf(seen)) expect(names(list)).toEqual(all());
    expect(seen.panel.every((link) => link.status === 'Won' && link.url)).toBe(true);
    expect(seen.program.crmAccount?.title).toBe(`${SECRET} account`);
    for (const history of [seen.projectHistory, seen.taskHistory])
      expect(JSON.stringify(history)).toContain(`${SECRET} deal`);
  });

  it('keeps the links and hides the names from a person who is on neither board', async () => {
    const seen = await reads(member);
    for (const list of linksOf(seen)) {
      expect(names(list)).toEqual(some());
      expect(bare(list).sort()).toEqual([crm.hidden, crm.hiddenAccount].sort());
    }
    expect(seen.program.crmAccount).toMatchObject({ id: crm.hiddenAccount, title: 'CRM record' });
    expect(seen.program.count).toBe(3);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    // The history keeps the event, and still names the record they can open.
    const linked = seen.taskHistory.filter((event) => event.verb === 'task.link_added');
    expect(linked.map((event) => (event.after as { title: string }).title).sort()).toEqual([
      'CRM record',
      'CRM record',
      'Spring order',
    ]);
  });

  it('hides every name from an address the network allow list of the CRM turns away (F-258)', async () => {
    const list = JSON.stringify({
      kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
    });
    const network = (metadata: string | null) =>
      org.query('update core.organization set metadata = $2 where id = $1', [org.orgId, metadata]);
    const readers = () => crmNameReaders({ ...owner }, crm.open, [owner.userId, onBoard.userId]);
    expect((await readers()).size).toBe(2);
    await network(list);
    try {
      from.address = '198.51.100.7';
      const outside = await reads({ ...owner });
      for (const links of linksOf(outside))
        expect(Object.values(names(links)).every((title) => title === 'CRM record')).toBe(true);
      expect(JSON.stringify(outside)).not.toContain(SECRET);
      // A notice is read later, from an address nobody knows yet.
      expect((await readers()).size).toBe(0);
      from.address = '203.0.113.9';
      for (const links of linksOf(await reads({ ...owner }))) expect(names(links)).toEqual(all());
      expect((await readers()).size).toBe(0);
    } finally {
      from.address = null;
      await network(null);
    }
  });

  it('names the client of a program, and the record a task came from, by the same rule', async () => {
    const read = async (ctx: DomainContext) => ({
      listed: (await listPrograms({ ...ctx })).find((row) => row.key === 'CLNT')?.customer,
      opened: (await getProgramDetail({ ...ctx }, 'CLNT')).customer,
      created: (await listProjectActivity({ ...ctx }, projectId)).items.find(
        (event) => event.verb === 'task.created' && 'createdFrom' in event.meta,
      ),
    });
    const named = { kind: 'crm_account', id: crm.hiddenAccount, name: `${SECRET} account` };
    for (const ctx of [owner, onBoard]) {
      const seen = await read(ctx);
      expect(seen).toMatchObject({ listed: named, opened: named });
      expect(seen.created?.meta).toMatchObject({ createdFrom: { target: { title: `${SECRET} deal` } } });
    }
    const seen = await read(member);
    expect(seen).toMatchObject({
      listed: { ...named, name: 'CRM record' },
      opened: { ...named, name: 'CRM record' },
      created: {
        after: { title: 'Prepare the papers' },
        meta: {
          createdFrom: { source: 'crm', target: { type: 'crm_item', id: crm.hidden, title: 'CRM record' } },
        },
      },
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  it('holds for a custom CRM role: read all alone opens no board, a board membership does', async () => {
    const full = await exported(owner);
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crm');
    try {
      const custom = async (label: string, permissions: string[]) => {
        const person = await org.member('member', label);
        const role = randomUUID();
        await org.query("insert into core.roles(id,org_id,app,label) values($1,$2,'crm',$3)", [
          role,
          org.orgId,
          label,
        ]);
        for (const permission of permissions)
          await org.query('insert into core.role_permissions(role_id,permission) values($1,$2)', [
            role,
            permission,
          ]);
        await org.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'crm',$3)", [
          org.orgId,
          person.userId,
          role,
        ]);
        return person;
      };
      const reader = await custom('Sales reader', [
        'crm.boards.read',
        'crm.items.read',
        'crm.boards.read_all',
      ]);
      const boardsOnly = await custom('Board names only', ['crm.boards.read']);
      // Only custom roles read as a guest: a board has to name the person, as in the CRM.
      expect(names((await reads(reader)).project)).toEqual(none());
      await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        org.orgId,
        boards.open,
        reader.userId,
      ]);
      const added = await reads({ ...reader });
      for (const list of linksOf(added)) expect(names(list)).toEqual(some());
      const told = [reader.userId, boardsOnly.userId];
      expect([...(await crmNameReaders(owner, crm.open, told))]).toEqual([reader.userId]);
      expect((await crmNameReaders(owner, crm.hidden, told)).size).toBe(0);
      expect(JSON.stringify(added)).not.toContain(SECRET);
      // No CRM role at all (OR-124): they know that a record is linked, and not which one.
      const noRole = await reads(await org.member('member', 'No CRM role'));
      for (const list of linksOf(noRole)) {
        expect(names(list)).toEqual(none());
        expect(list.length).toBeGreaterThan(0);
      }
      expect(JSON.stringify(noRole)).not.toMatch(/Quiet takeover|Spring order/);
      const noItems = await reads(boardsOnly);
      for (const list of linksOf(noItems)) expect(names(list)).toEqual(none());
      expect(JSON.stringify(noItems)).not.toMatch(/Quiet takeover|Spring order/);

      // F-200: the export of everything keeps every row and goes by the same rule.
      const admin = await org.member('admin', 'Projects admin');
      const role = randomUUID();
      await org.query("insert into core.roles(id,org_id,app,label) values($1,$2,'crm','Board names')", [
        role,
        org.orgId,
      ]);
      await org.query("insert into core.role_permissions(role_id,permission) values($1,'crm.boards.read')", [
        role,
      ]);
      await org.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'crm',$3)", [
        org.orgId,
        admin.userId,
        role,
      ]);
      const limited = await exported(admin);
      for (const file of ['record_links.csv', 'activity.csv']) {
        expect(full.get(file)).toContain(`${SECRET} deal`);
        expect(limited.get(file)).not.toMatch(/Quiet takeover|Spring order/);
        expect(limited.get(file)).toContain('CRM record');
        expect(limited.get(file)?.split('\n').length).toBeGreaterThanOrEqual(
          full.get(file)?.split('\n').length ?? 0,
        );
      }
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    }
  });

  it('lets that person refresh without a rule taking the hidden stage for a new one', async () => {
    await org.query(
      "update pm.integration_links set cached_status = 'Quiet stage' where org_id = $1 and target_id = $2",
      [org.orgId, crm.hidden],
    );
    expect(names(await refreshLinks({ ...member }, { taskId }))).toEqual(some());
    const kept = await org.query<{ cached_title: string; cached_status: string }>(
      'select cached_title, cached_status from pm.integration_links where org_id = $1 and task_id = $2 and target_id = $3',
      [org.orgId, taskId, crm.hidden],
    );
    expect(kept).toEqual([{ cached_title: `${SECRET} deal`, cached_status: 'Quiet stage' }]);
    expect(JSON.stringify(await reads(member))).not.toMatch(/Quiet/);
  });

  it('keeps automations reading for the organization', async () => {
    const job: DomainContext = { ...member, actorKind: 'automation' };
    expect(names(await listLinks(job, { taskId }))).toEqual(all());
  });

  it('names the record in a notice only to a person who may open it, and in no rule text (F-199)', async () => {
    const told = async (person: DomainContext) =>
      (
        await org.query<{ title: string; body: string | null }>(
          'select title, body from pm.notifications where org_id = $1 and user_id = $2 order by created_at',
          [org.orgId, person.userId],
        )
      ).map((note) => `${note.title} / ${note.body}`);
    const assign = (person: DomainContext, title: string) =>
      createTaskFromExternal(
        db,
        { orgId: org.orgId, userId: owner.userId },
        {
          source: 'crm',
          projectId,
          title,
          assigneeId: person.userId,
          link: { type: 'crm_item', id: crm.hidden, title: `${SECRET} deal`, status: 'Proposal' },
        },
        { projectsUrl: 'http://localhost' },
      );
    const made = await assign(member, 'Send the offer');
    await assign(onBoard, 'Sign the offer');
    expect(await told(member)).toEqual([expect.stringContaining('From CRM: CRM record')]);
    expect(await told(onBoard)).toEqual([expect.stringContaining(`From CRM: ${SECRET} deal`)]);

    await createAutomation(owner, {
      projectId,
      name: 'Stage note',
      trigger: { type: 'crm_stage_changed' },
      conditions: [],
      actions: [
        { type: 'notify', target: 'assignee', message: '{record} is at {stage}' },
        { type: 'add_comment', body: 'Check {record}' },
      ],
    });
    await org.query(
      `insert into pm.integration_events (org_id, source, kind, target_type, target_id, title, before_status, after_status)
       values ($1, 'crm', 'record_status_changed', 'crm_item', $2, $3, 'Proposal', 'Won')`,
      [org.orgId, crm.hidden, `${SECRET} deal`],
    );
    await drainIntegrationEvents(owner, { force: true });
    const notes = await told(member);
    expect(notes.some((note) => note.startsWith('CRM record moved to Won'))).toBe(true);
    expect(notes.some((note) => note.startsWith('CRM record is at Won'))).toBe(true);
    const named = await told(onBoard);
    expect(named.some((note) => note.startsWith(`${SECRET} deal moved to Won`))).toBe(true);
    expect(named.some((note) => note.startsWith('CRM record is at Won'))).toBe(true);
    const comments = await org.query<{ body: string }>('select body from pm.comments where task_id = $1', [
      made.task.id,
    ]);
    expect(JSON.stringify(comments)).toContain('Check CRM record');
    expect(JSON.stringify([notes, comments])).not.toContain(SECRET);
  });

  it('runs a stage rule whoever starts the sweep, from any network (F-258)', async () => {
    const target = await createTask(owner, { projectId, title: 'Watch the stage' });
    await addLink(owner, { taskId: target.id, targetType: 'crm_item', targetId: crm.hidden });
    await createAutomation(owner, {
      projectId,
      name: 'Sweep note',
      trigger: { type: 'crm_stage_changed' },
      conditions: [],
      actions: [{ type: 'add_comment', body: 'Swept to {stage}' }],
    });
    await org.query(
      `insert into crm.columns(org_id,board_id,key,type,title,position,settings)
       values($1,$2,'stage','status','Stage','a0','{"labels":[{"id":"won","name":"Won"}]}'::jsonb)`,
      [org.orgId, boards.deals],
    );
    await org.query(`update crm.items set "values" = '{"stage":{"labelId":"won"}}'::jsonb where id = $1`, [
      crm.hidden,
    ]);
    await org.query('update core.organization set metadata = $2 where id = $1', [
      org.orgId,
      JSON.stringify({
        kitstak: { settings: { ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] } },
      }),
    ]);
    from.address = '198.51.100.7';
    try {
      // A person who may not open the board, at an address outside the list.
      await sweepAutomations({ ...member }, { force: true });
      const comments = await org.query<{ body: string }>('select body from pm.comments where task_id = $1', [
        target.id,
      ]);
      expect(comments.map((row) => row.body).join()).toContain('Swept to Won');
      expect(names(await listLinks({ ...member }, { taskId: target.id }))).toEqual({
        [crm.hidden]: 'CRM record',
      });
    } finally {
      from.address = null;
      await org.query('update core.organization set metadata = null where id = $1', [org.orgId]);
      await org.query(`update crm.items set "values" = '{}'::jsonb where id = $1`, [crm.hidden]);
    }
  });

  it('checks the readers of a notice by the rule of each person, and names nothing when it fails', async () => {
    const people = [owner, member, onBoard];
    const who = async (itemId: string) => {
      const readers = await crmNameReaders(
        owner,
        itemId,
        people.map((person) => person.userId),
      );
      return people.map((person) => readers.has(person.userId));
    };
    expect(await who(crm.hidden)).toEqual([true, false, true]);
    expect(await who(crm.open)).toEqual([true, true, true]);
    expect(await who(randomUUID())).toEqual([false, false, false]);
    const other = await createTestOrg('crm-notice-other');
    try {
      const stranger = await other.member('owner');
      expect((await crmNameReaders(owner, crm.open, [stranger.userId])).size).toBe(0);
      expect((await crmNameReaders(stranger, crm.open, [stranger.userId])).size).toBe(0);
    } finally {
      await other.destroy();
    }
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'no-such-app');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await who(crm.open)).toEqual([false, false, false]);
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    }
  });

  it('keeps clients with hidden names apart on the home page', async () => {
    const second = randomUUID();
    await item(randomUUID(), 'accounts', 'private', second, `${SECRET} partner`);
    await createFixtureProgram(owner, { key: 'SCND', startDate: '2026-01-05', withSchedule: false });
    const [program] = await org.query<{ id: string }>(
      "select id from pm.projects where org_id = $1 and key = 'SCND'",
      [org.orgId],
    );
    await linkRecords(shared(db), {
      orgId: org.orgId,
      createdBy: owner.userId,
      from: { type: 'pm_program', id: program!.id },
      to: { type: 'crm_account', id: second },
      relation: 'belongs_to',
      cache: { title: `${SECRET} partner` },
    });
    const { rows } = await customerPulse({ ...member });
    const clients = rows.filter((row) => row.customerName === 'CRM record');
    expect(clients.map((row) => [row.key, row.programs.map((entry) => entry.key)]).sort()).toEqual(
      [
        [crm.hiddenAccount, ['CLNT']],
        [second, ['SCND']],
      ].sort(),
    );
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });

  it('names the deal in the history of a recipe only to a person who may open it', async () => {
    const recipe = randomUUID();
    await org.query(
      `insert into pm.record_triggers (id, org_id, kind, name, config) values ($1, $2, 'crm_deal_won', 'Won deals', '{}'::jsonb)`,
      [recipe, org.orgId],
    );
    const runs = [
      ['crm_item', crm.hidden, `${SECRET} deal`],
      ['crm_item', crm.open, 'Spring order'],
      ['wms_receipt', 'R-1', 'Receipt R-1'],
    ];
    for (const [type, id, title] of runs)
      await org.query(
        `insert into pm.record_trigger_runs (org_id, trigger_id, record_type, record_id, record_title, status, message)
         values ($1, $2, $3, $4, $5, 'skipped', 'Nothing to do')`,
        [org.orgId, recipe, type, id, title],
      );
    const history = async (person: DomainContext) =>
      Object.fromEntries(
        (await listRecordTriggers({ ...person }))
          .flatMap((row) => row.recentRuns)
          .map((run) => [run.recordId, run.recordTitle]),
      );
    const named = { [crm.hidden]: `${SECRET} deal`, [crm.open]: 'Spring order', 'R-1': 'Receipt R-1' };
    expect(await history(owner)).toEqual(named);
    expect(await history(onBoard)).toEqual(named);
    expect(await history(member)).toEqual({ ...named, [crm.hidden]: 'CRM record' });
  });

  it('hides the name once the record is gone, except from people who read every board', async () => {
    const [link] = (await listLinks({ ...owner }, { taskId })).filter((row) => row.targetId === crm.hidden);
    // A person who may change the task can take a link away without seeing what it names.
    await removeLink(member, link!.id);
    const removed = async (ctx: DomainContext) =>
      JSON.stringify(
        (await listTaskActivity({ ...ctx }, taskId)).items.filter(
          (event) => event.verb === 'task.link_removed',
        ),
      );
    expect(await removed(owner)).toContain(SECRET);
    expect(await removed(member)).not.toContain(SECRET);
    expect(await removed(member)).toContain('CRM record');
    await org.query('update crm.items set deleted_at = now() where id = $1', [crm.open]);
    expect(names(await listLinks({ ...member }, { taskId }))[crm.open]).toBe('CRM record');
    expect(names(await listLinks({ ...owner }, { taskId }))[crm.open]).toBe('Spring order');
  });
});
