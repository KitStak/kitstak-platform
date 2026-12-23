/** Files on tasks and projects: who reads them, what follows a task, undo, and what a comment shows. */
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
});
