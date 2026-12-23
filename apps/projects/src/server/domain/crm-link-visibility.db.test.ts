/**
 * F-195: a stored link keeps a copy of the CRM record's name, stage and address. Projects shows that
 * copy only to people the CRM would show the record to, wherever the link is read.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { linkRecords } from '@kitstak/db/record-links';
import { createTaskFromExternal } from '@kitstak/pm-bridge';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { db } from '@/server/db';
import type { DomainContext } from './_shared';
import { listProjectActivity, listTaskActivity } from './activity';
import { addLink, listLinks, listProjectTaskLinks, refreshLinks, removeLink } from './links';
import { shared } from './programs/_program';
import { createFixtureProgram } from './programs/fixture';
import { listRecordLinksFor } from './programs/links';
import { getProgramDetail, listPrograms } from './programs/programs';
import { createProject } from './projects';
import { createTask, getTaskDetail } from './tasks';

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
  const targets = (links: readonly { targetId: string }[]) => links.map((link) => link.targetId).sort();
  const ids = (links: readonly { id: string }[]) => links.map((link) => link.id).sort();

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
  ])('shows every link to %s', async (_who, who) => {
    const all = Object.values(crm).sort();
    const seen = await reads({ ...who() });
    for (const list of [seen.project, seen.task, seen.board, seen.page]) {
      const once = [...new Set(targets(list))];
      expect(once).toEqual(all);
    }
    expect(ids(seen.projectPanel)).toEqual(all);
    expect(ids(seen.panel)).toEqual(all);
    expect(seen.program.crmAccount?.title).toBe(`${SECRET} account`);
    for (const history of [seen.projectHistory, seen.taskHistory])
      expect(JSON.stringify(history)).toContain(`${SECRET} deal`);
  });

  it('shows a person who is on neither board only the link they could open in the CRM', async () => {
    const seen = await reads(member);
    for (const list of [seen.project, seen.task, seen.board, seen.page])
      expect(targets(list)).toEqual([crm.open]);
    expect(ids(seen.projectPanel)).toEqual([crm.open]);
    expect(ids(seen.panel)).toEqual([crm.open]);
    expect(seen.program).toMatchObject({ crmDeal: { id: crm.open }, crmAccount: null });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    // The history keeps the event, and still names the record they can open.
    const linked = seen.taskHistory.filter((event) => event.verb === 'task.link_added');
    expect(linked).toHaveLength(3);
    expect(JSON.stringify(linked)).toContain('Spring order');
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
      listed: { ...named, name: 'CRM account' },
      opened: { ...named, name: 'CRM account' },
      created: {
        after: { title: 'Prepare the papers' },
        meta: { createdFrom: { source: 'crm', target: { type: 'crm_item', id: crm.hidden } } },
      },
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  it('holds for a custom CRM role: read all alone opens no board, a board membership does', async () => {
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
      expect(targets((await reads(reader)).project)).toEqual([]);
      await org.query('insert into crm.board_members(org_id,board_id,user_id) values($1,$2,$3)', [
        org.orgId,
        boards.open,
        reader.userId,
      ]);
      const added = await reads({ ...reader });
      expect(targets(added.project)).toEqual([crm.open]);
      expect(ids(added.panel)).toEqual([crm.open]);
      expect(JSON.stringify(added)).not.toContain(SECRET);
      const none = await reads(boardsOnly);
      expect([...none.project, ...none.task, ...none.page, ...none.panel, ...none.projectPanel]).toEqual([]);
      expect(JSON.stringify(none)).not.toMatch(/Quiet takeover|Spring order/);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
    }
  });

  it('gives a refresh by that person the same links, and leaves the hidden ones as they were', async () => {
    expect(targets(await refreshLinks({ ...member }, { taskId }))).toEqual([crm.open]);
    expect(targets(await listLinks({ ...owner }, { taskId }))).toEqual(Object.values(crm).sort());
  });

  it('keeps automations reading for the organization', async () => {
    const job: DomainContext = { ...member, actorKind: 'automation' };
    expect(targets(await listLinks(job, { taskId }))).toEqual(Object.values(crm).sort());
  });

  it('hides the link and its name once the record is gone, except from people who read every board', async () => {
    const [link] = (await listLinks({ ...owner }, { taskId })).filter((row) => row.targetId === crm.hidden);
    await removeLink(owner, link!.id);
    const removed = async (ctx: DomainContext) =>
      JSON.stringify(
        (await listTaskActivity({ ...ctx }, taskId)).items.filter(
          (event) => event.verb === 'task.link_removed',
        ),
      );
    expect(await removed(owner)).toContain(SECRET);
    expect(await removed(member)).not.toContain(SECRET);
    await org.query('update crm.items set deleted_at = now() where id = $1', [crm.open]);
    expect(await listLinks({ ...member }, { taskId })).toEqual([]);
    expect(targets(await listLinks({ ...owner }, { taskId }))).toContain(crm.open);
  });
});
