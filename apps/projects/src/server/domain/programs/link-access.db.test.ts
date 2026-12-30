/**
 * F-167: a link between two Projects records needs access to both of them, however it is made, and
 * a link that is already stored shows only to people who can open the record on its other side.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkRecords } from '@kitstak/db/record-links';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { db } from '@/server/db';
import { guardedLinkRecord } from '@/server/agent/guarded';
import { linkRecordOperation, unlinkRecordOperation } from '@/server/operations/program-links';
import { createProgramOperation } from '@/server/operations/programs';
import type { DomainContext } from '../_shared';
import { addProjectMembers, createProject } from '../projects';
import { createTask } from '../tasks';
import { shared } from './_program';
import { getDraft, saveDraft } from './drafts';
import { createFixtureProgram, fixturePayload } from './fixture';
import { listRecordLinksFor, programKeysByDeal } from './links';
import { copyProgram, takenKeysWithNames } from './programs';
import { listMyActivity, listProjectActivity } from '../activity';

const ready = await databaseReady(['pm.projects', 'pm.program_variants', 'core.record_links']);

describe.skipIf(!ready)('links between Projects records', () => {
  let org: TestOrg;
  let owner: DomainContext, editor: DomainContext;
  let programId = '';
  const secret = { project: '', program: '', task: '', variant: '' };
  let openProject = '';

  const program = () => ({ type: 'pm_program' as const, id: programId });
  const hidden = () => [
    { type: 'pm_project' as const, id: secret.project },
    { type: 'pm_program' as const, id: secret.program },
    { type: 'pm_task' as const, id: secret.task },
    { type: 'pm_variant' as const, id: secret.variant },
  ];
  const edges = () =>
    org.query<{ from_id: string; to_id: string }>(
      `select from_id, to_id from core.record_links where org_id = $1
        and (from_id = any($2::text[]) or to_id = any($2::text[]))`,
      [org.orgId, Object.values(secret)],
    );
  const idOf = async (key: string) =>
    (
      await org.query<{ id: string }>('select id from pm.projects where org_id = $1 and key = $2', [
        org.orgId,
        key,
      ])
    )[0]!.id;
  const newProgram = (key: string, projectIds: string[]) => {
    const payload = fixturePayload({
      key,
      name: 'Linked kits',
      ownerId: editor.userId,
      startDate: '2026-01-05',
      withSchedule: false,
    });
    return { ...payload, links: { ...payload.links, projectIds } };
  };

  beforeAll(async () => {
    org = await createTestOrg('link-access');
    owner = await org.member('owner');
    editor = await org.member('member');
    const project = await createProject(owner, {
      name: 'Quiet acquisition',
      key: 'QUIET',
      visibility: 'private',
    });
    secret.project = project.id;
    secret.task = (await createTask(owner, { projectId: project.id, title: 'Sign the papers' })).id;
    await createFixtureProgram(owner, { key: 'HUSH', startDate: '2026-01-05', withSchedule: false });
    secret.program = await idOf('HUSH');
    await org.query("update pm.projects set visibility = 'private' where id = $1", [secret.program]);
    secret.variant = (
      await org.query<{ id: string }>('select id from pm.program_variants where program_id = $1 limit 1', [
        secret.program,
      ])
    )[0]!.id;
    openProject = (await createProject(owner, { name: 'Open work', key: 'OPEN' })).id;
    await createFixtureProgram(editor, { key: 'MINE', startDate: '2026-01-05', withSchedule: false });
    programId = await idOf('MINE');
  });
  afterAll(() => org?.destroy());

  it('refuses a link to a record the person cannot open, from either side', async () => {
    for (const other of hidden()) {
      for (const [from, to] of [
        [program(), other],
        [other, program()],
      ] as const) {
        await expect(
          linkRecordOperation.run({ from, to, relation: 'related' }, editor),
          `${from.type} to ${to.type}`,
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(guardedLinkRecord.run({ from, to, relation: 'related' }, editor)).rejects.toMatchObject({
          code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/),
        });
      }
    }
    expect(await edges()).toEqual([]);
  });

  it('refuses a new program that names a project the person cannot open, and makes nothing', async () => {
    // A program is not a project, so its id is refused the same way.
    for (const id of [secret.project, secret.program, 'not-an-id'])
      await expect(createProgramOperation.run(newProgram('NEWA', [openProject, id]), editor)).rejects.toThrow(
        /related projects/,
      );
    expect(await edges()).toEqual([]);
    expect(
      await org.query("select 1 from pm.projects where org_id = $1 and key = 'NEWA'", [org.orgId]),
    ).toEqual([]);
  });

  it('opens a draft without the projects the person can no longer open, so it can be finished', async () => {
    const payload = newProgram('NEWC', [openProject, secret.project]);
    const { id } = await saveDraft(editor, { title: 'Draft', step: 5, payload: { ...payload } });
    const draft = await getDraft(editor, id);
    expect(draft.payload).toEqual({ ...payload, links: { ...payload.links, projectIds: [openProject] } });
    await createProgramOperation.run(draft.payload as unknown as typeof payload, editor);
    // A draft with no links, or with some other shape, opens as it was saved.
    for (const odd of [{ v: 1 }, { links: null }, { links: { projectIds: 'x' } }]) {
      const saved = await saveDraft(editor, { title: 'Odd', step: 0, payload: odd });
      expect((await getDraft(editor, saved.id)).payload).toEqual(odd);
    }
  });

  it('still links what the person can open', async () => {
    const link = await linkRecordOperation.run(
      { from: program(), to: { type: 'pm_project', id: openProject }, relation: 'related' },
      editor,
    );
    expect(link).toMatchObject({ type: 'pm_project', id: openProject, title: 'Open work (OPEN)' });
    await createProgramOperation.run(newProgram('NEWB', [openProject]), editor);
    const links = await listRecordLinksFor(editor, { type: 'pm_program', id: await idOf('NEWB') });
    expect(links.map((item) => item.id)).toEqual([openProject]);
  });

  it('shows a stored link only to people who can open the other record', async () => {
    for (const other of hidden())
      await linkRecords(shared(db), {
        orgId: org.orgId,
        createdBy: owner.userId,
        from: program(),
        to: other,
        relation: 'related',
        cache: { title: 'Kept title', status: 'Kept status' },
      });
    const ids = async (ctx: DomainContext) =>
      (await listRecordLinksFor(ctx, program())).map((item) => item.id).sort();
    expect(await ids(editor)).toEqual([openProject]);
    expect(await ids(owner)).toEqual([openProject, ...Object.values(secret)].sort());
    // Added to the project, the person sees the project and its task, and still not the program.
    await addProjectMembers(owner, secret.project, [{ userId: editor.userId, role: 'viewer' }]);
    expect(await ids(editor)).toEqual([openProject, secret.project, secret.task].sort());
    // Once it is deleted, the owner still sees that a link is there, and nobody else does.
    await org.query('update pm.projects set deleted_at = now() where id = $1', [secret.program]);
    const gone = (await listRecordLinksFor(owner, program())).find((item) => item.id === secret.program);
    expect(gone).toMatchObject({ dangling: true, url: null });
    expect(await ids(editor)).not.toContain(secret.program);
    await org.query('update pm.projects set deleted_at = null where id = $1', [secret.program]);
  });

  it('answers and removes a link whose first side is a task or a variant (F-221)', async () => {
    const task = await createTask(editor, { projectId: openProject, title: 'Order labels' });
    const [variant] = await org.query<{ id: string }>(
      'select id from pm.program_variants where program_id = $1 limit 1',
      [programId],
    );
    const fresh = (await createProject(editor, { name: 'Label room', key: 'LABEL' })).id;
    for (const from of [
      { type: 'pm_task' as const, id: task.id },
      { type: 'pm_variant' as const, id: variant!.id },
    ]) {
      const link = await linkRecordOperation.run(
        { from, to: { type: 'pm_project', id: fresh }, relation: 'related' },
        editor,
      );
      expect(link, from.type).toMatchObject({ type: 'pm_project', id: fresh, title: 'Label room (LABEL)' });
      await unlinkRecordOperation.run({ linkId: link.linkId }, editor);
      expect(await listRecordLinksFor(editor, { type: 'pm_project', id: fresh })).toEqual([]);
    }
    // The add is on record under the task, and under the program of the variant. The store keeps the
    // other project as the first side of both links, so the removal is on record there.
    const logged = await org.query<{ verb: string; entity_type: string; entity_id: string }>(
      `select verb, entity_type, entity_id from pm.activity
        where org_id = $1 and verb in ('link.added', 'link.removed') and entity_id = any($2::uuid[])`,
      [org.orgId, [task.id, programId, fresh]],
    );
    expect(new Set(logged.map((row) => `${row.verb} ${row.entity_type} ${row.entity_id}`))).toEqual(
      new Set([
        `link.added task ${task.id}`,
        `link.added project ${programId}`,
        `link.removed project ${fresh}`,
      ]),
    );
  });

  it('removes a link from the side that is left once the first side is deleted (F-221)', async () => {
    const [first, left] = [
      (await createProject(owner, { name: 'Gone soon', key: 'GONE' })).id,
      (await createProject(owner, { name: 'Stays here', key: 'STAY' })).id,
    ];
    const link = await linkRecordOperation.run(
      { from: { type: 'pm_project', id: first }, to: { type: 'pm_project', id: left }, relation: 'related' },
      owner,
    );
    await org.query('update pm.projects set deleted_at = now() where id = $1', [first]);
    const viewer = await org.member('member');
    await org.query("update pm.projects set visibility = 'private' where id = $1", [left]);
    await expect(unlinkRecordOperation.run({ linkId: link.linkId }, viewer)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await listRecordLinksFor(owner, { type: 'pm_project', id: left })).toHaveLength(1);
    await unlinkRecordOperation.run({ linkId: link.linkId }, owner);
    expect(await listRecordLinksFor(owner, { type: 'pm_project', id: left })).toEqual([]);
  });

  it('names the program of a deal only to people who can open that program', async () => {
    const deal = '00000000-0000-4000-8000-000000000167';
    for (const id of [secret.program, programId])
      await org.query(
        `insert into core.record_links (org_id, from_type, from_id, to_type, to_id, relation)
         values ($1, 'pm_program', $2, 'crm_deal', $3, 'related')`,
        [org.orgId, id, id === programId ? deal : deal.replace('0167', '0168')],
      );
    expect([...(await programKeysByDeal(editor)).values()]).toEqual(['MINE']);
    expect([...(await programKeysByDeal(owner)).values()].sort()).toEqual(['HUSH', 'MINE']);
  });

  it('lists every key in use, with a name only for what the person can open (F-184)', async () => {
    const taken = async (ctx: DomainContext) =>
      new Map((await takenKeysWithNames(ctx)).map((row) => [row.key, row.usedBy]));
    // The editor joined the project QUIET in an earlier test, so a fresh member asks here.
    const mine = await taken(await org.member('member'));
    expect(mine.get('OPEN')).toEqual({ name: 'Open work', kind: 'project' });
    expect(mine.get('QUIET')).toBeNull();
    expect(mine.get('HUSH')).toBeNull();
    const all = await taken(owner);
    expect(all.get('QUIET')).toEqual({ name: 'Quiet acquisition', kind: 'project' });
    expect(all.get('HUSH')).toMatchObject({ kind: 'program' });
    expect([...mine.keys()].sort()).toEqual([...all.keys()].sort());
  });

  it('names the source of a copy only to people who can open it (F-185)', async () => {
    const copy = await copyProgram(owner, 'HUSH', {
      key: 'COPY',
      name: 'Shared copy',
      startDate: '2026-02-02',
      include: { priceCard: false, links: false, members: false },
    });
    const id = await idOf(copy.key);
    await org.query("update pm.projects set visibility = 'org' where id = $1", [id]);
    const source = async (ctx: DomainContext) =>
      (await listProjectActivity(ctx, id)).items.find((item) => item.verb === 'program.copied')?.after;
    expect(await source(owner)).toEqual({ from: 'HUSH' });
    expect(await source(await org.member('member'))).toEqual({});
    expect((await listMyActivity(owner)).find((item) => item.verb === 'program.copied')?.after).toEqual({
      from: 'HUSH',
    });
  });
});
