/** Files on tasks and projects: who reads them, what follows a task, undo, and what a comment shows. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import {
  deleteAttachment,
  listProjectAttachments,
  listTaskAttachments,
  readAttachment,
  restoreAttachment,
  uploadAttachment,
} from './attachments';
import { addComment, listComments } from './comments';
import { createProject } from './projects';
import { createTask, moveTaskToProject } from './tasks';

const text = (value: string) => new TextEncoder().encode(value);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe.skipIf(!(await databaseReady()))('files', () => {
  let org: TestOrg;
  let owner: Awaited<ReturnType<TestOrg['member']>>;
  let guest: typeof owner;
  let project: Awaited<ReturnType<typeof createProject>>;
  let taskId: string;

  beforeAll(async () => {
    org = await createTestOrg('files');
    owner = await org.member('owner');
    guest = await org.member('guest');
    project = await createProject(owner, { key: 'FIL', name: 'Files', visibility: 'private' });
    taskId = (await createTask(owner, { projectId: project.id, title: 'Proof' })).id;
  });
  afterAll(() => org?.destroy());

  it('keeps a file on a task: same bytes back, listed on the task and the project', async () => {
    const file = await uploadAttachment(owner, {
      taskId,
      name: 'proof.png',
      contentType: 'image/png',
      bytes: PNG,
    });
    expect(file).toMatchObject({
      projectId: project.id,
      taskId,
      commentId: null,
      name: 'proof.png',
      contentType: 'image/png',
      sizeBytes: PNG.byteLength,
      url: `/api/v1/attachments/${file.id}`,
      uploadedBy: owner.userId,
    });
    const read = await readAttachment(owner, file.id);
    expect(read).toMatchObject({ name: 'proof.png', contentType: 'image/png', redirectUrl: null });
    expect(new Uint8Array(read.bytes!)).toEqual(PNG);
    expect((await listTaskAttachments(owner, taskId)).map((f) => f.id)).toContain(file.id);
    expect((await listProjectAttachments(owner, project.id)).map((f) => f.id)).toContain(file.id);
  });

  it('cuts a long name before an emoji, never through it', async () => {
    const name = `${'a'.repeat(199)}\u{1F600}.png`;
    const file = await uploadAttachment(owner, { taskId, name, contentType: 'image/png', bytes: PNG });
    expect(file.name).toBe('a'.repeat(199));
    await deleteAttachment(owner, file.id);
  });

  it('refuses an empty file and one with no place, and never keeps a page as a page', async () => {
    const base = { taskId, name: 'x', contentType: 'text/plain' };
    await expect(uploadAttachment(owner, { ...base, bytes: new Uint8Array() })).rejects.toThrow(
      'That file is empty.',
    );
    await expect(uploadAttachment(owner, { ...base, taskId: null, bytes: text('x') })).rejects.toThrow(
      'Choose a task or project for this file.',
    );
    const page = await uploadAttachment(owner, {
      ...base,
      name: 'a.html',
      contentType: 'text/html',
      bytes: text('<script>1</script>'),
    });
    expect(page.contentType).not.toMatch(/html/);
  });

  it('keeps a file whose bytes say nothing, such as a design file', async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 0xff]);
    const file = await uploadAttachment(owner, {
      projectId: project.id,
      name: 'part.dwg',
      contentType: '',
      bytes,
    });
    expect(file).toMatchObject({ contentType: 'application/octet-stream', taskId: null });
    expect(new Uint8Array((await readAttachment(owner, file.id)).bytes!)).toEqual(bytes);
  });

  it('shows a file to nobody outside the project', async () => {
    const [file] = await listTaskAttachments(owner, taskId);
    await expect(readAttachment(guest, file!.id)).rejects.toThrow();
    await expect(deleteAttachment(guest, file!.id)).rejects.toThrow();
    const other = await createTestOrg('files-other');
    try {
      await expect(readAttachment(await other.member('owner'), file!.id)).rejects.toThrow('That file');
    } finally {
      await other.destroy();
    }
  });

  it('puts a file away and brings it back', async () => {
    const file = await uploadAttachment(owner, {
      taskId,
      name: 'undo.txt',
      contentType: 'text/plain',
      bytes: text('undo'),
    });
    await deleteAttachment(owner, file.id);
    await expect(readAttachment(owner, file.id)).rejects.toThrow('That file');
    expect((await listTaskAttachments(owner, taskId)).map((f) => f.id)).not.toContain(file.id);
    expect((await restoreAttachment(owner, file.id)).id).toBe(file.id);
    expect(Buffer.from((await readAttachment(owner, file.id)).bytes!).toString()).toBe('undo');
  });

  it('shows a file on its comment, and moves it with its task', async () => {
    const task = await createTask(owner, { projectId: project.id, title: 'Moves' });
    const file = await uploadAttachment(owner, {
      taskId: task.id,
      name: 'note.txt',
      contentType: 'text/plain',
      bytes: text('note'),
    });
    await addComment(owner, { taskId: task.id, body: 'See the file', attachmentIds: [file.id] });
    expect((await listComments(owner, task.id))[0]!.attachments.map((f) => f.id)).toEqual([file.id]);
    const target = await createProject(owner, { key: 'FID', name: 'Target', visibility: 'private' });
    await moveTaskToProject(owner, task.id, target.id);
    expect((await listProjectAttachments(owner, target.id)).map((f) => f.id)).toEqual([file.id]);
    expect((await listProjectAttachments(owner, project.id)).map((f) => f.id)).not.toContain(file.id);
    expect(Buffer.from((await readAttachment(owner, file.id)).bytes!).toString()).toBe('note');
  });

  const stored = (id: string) =>
    org.query(
      'select owner_type, owner_id, content_type, deleted_at is not null as gone from core.document_files where id = $1',
      [id],
    );

  it('keeps the bytes in the documents service, not in the Projects row', async () => {
    const [file] = await listTaskAttachments(owner, taskId);
    expect(await stored(file!.id)).toMatchObject([{ owner_type: 'task', owner_id: taskId, gone: false }]);
    expect(await org.query('select storage, data from pm.attachments where id = $1', [file!.id])).toEqual([
      { storage: 'db', data: null },
    ]);
  });

  it('opens a file whose task or project id was sent in capitals', async () => {
    for (const target of [{ taskId: taskId.toUpperCase() }, { projectId: project.id.toUpperCase() }]) {
      const file = await uploadAttachment(owner, {
        ...target,
        name: 'capitals.txt',
        contentType: 'text/plain',
        bytes: text('capitals'),
      });
      expect(Buffer.from((await readAttachment(owner, file.id)).bytes!).toString()).toBe('capitals');
    }
  });

  it('carries over what the earlier release writes, puts away, brings back and deletes', async () => {
    const id = crypto.randomUUID();
    await org.query(
      "insert into pm.attachments(id,org_id,project_id,name,content_type,size_bytes,storage,data) values($1,$2,$3,'a/b.txt','Text/Plain; charset=utf-8',3,'db','old')",
      [id, org.orgId, project.id],
    );
    expect(await stored(id)).toEqual([
      { owner_type: 'project', owner_id: project.id, content_type: 'text/plain', gone: false },
    ]);
    expect(Buffer.from((await readAttachment(owner, id)).bytes!).toString()).toBe('old');
    await org.query('update pm.attachments set deleted_at = now() where id = $1', [id]);
    expect(await stored(id)).toMatchObject([{ gone: true }]);
    expect((await restoreAttachment(owner, id)).id).toBe(id);
    expect(await stored(id)).toMatchObject([{ gone: false }]);
    await org.query('delete from pm.attachments where id = $1', [id]);
    expect(await stored(id)).toEqual([]);
  });

  it('deletes the file with a task that is deleted for good', async () => {
    const task = await createTask(owner, { projectId: project.id, title: 'Gone' });
    const file = await uploadAttachment(owner, {
      taskId: task.id,
      name: 'gone.txt',
      contentType: 'text/plain',
      bytes: text('gone'),
    });
    await org.query('delete from pm.tasks where id = $1', [task.id]);
    expect(await stored(file.id)).toEqual([]);
  });

  it('still opens a file the earlier release kept in the public store', async () => {
    const id = crypto.randomUUID();
    await org.query(
      "insert into pm.attachments(id,org_id,project_id,name,content_type,size_bytes,storage,storage_key) values($1,$2,$3,'b.png','image/png',3,'blob','https://files.example.test/b.png')",
      [id, org.orgId, project.id],
    );
    expect(await stored(id)).toEqual([]);
    expect(await readAttachment(owner, id)).toMatchObject({
      bytes: null,
      redirectUrl: 'https://files.example.test/b.png',
    });
  });

  it('gives the guard role only the Projects files of its own organization', async () => {
    const [file] = await listTaskAttachments(owner, taskId);
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      // The guard scripts make this role after the migrations. Everything here is rolled back.
      await client.query(
        "do $$ begin if not exists (select from pg_roles where rolname = 'pm_app') then create role pm_app nologin nosuperuser nobypassrls noinherit; end if; end $$",
      );
      const migration = readFileSync(resolve(process.cwd(), 'drizzle/0020_core_documents.sql'), 'utf8');
      await client.query(migration.split('--> statement-breakpoint')[0]!);
      await client.query('grant usage on schema core to pm_app');
      await client.query('set local role pm_app');
      const seen = async (orgId: string, app = 'projects') => {
        await client.query("select set_config('pm.org_id', $1, true)", [orgId]);
        const found = await client.query('select id from core.document_files where id = $1 and app = $2', [
          file!.id,
          app,
        ]);
        return found.rowCount;
      };
      expect(await seen(org.orgId)).toBe(1);
      expect(await seen(crypto.randomUUID())).toBe(0);
      expect(await seen('')).toBe(0);
      await seen(org.orgId);
      await expect(
        client.query(
          "insert into core.document_files(org_id,app,purpose,owner_type,owner_id,name,content_type,size_bytes,sha256,storage,data) values($1,'ledger','bill','bill','1','x','text/plain',1,repeat('0',64),'db','x')",
          [org.orgId],
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await client.query('rollback');
      await client.end();
    }
  });
});
