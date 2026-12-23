/** Text that is cut before it is stored in jsonb never holds half an emoji, which Postgres refuses (F-174). */
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { db } from '@/server/db';
import { activity } from '@/server/db/schema';
import type { DomainContext } from './_shared';
import { addComment, editComment } from './comments';
import { createProject } from './projects';
import { createTask } from './tasks';

const ready = await databaseReady();

describe.skipIf(!ready)('text cut in the middle of an emoji', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let taskId: string;

  beforeAll(async () => {
    org = await createTestOrg('cut-text');
    owner = await org.member('owner');
    const project = await createProject(owner, { name: 'Cut', key: 'CUT', visibility: 'org' });
    taskId = (await createTask(owner, { projectId: project.id, title: 'Cut' })).id;
  });
  afterAll(async () => {
    await org?.destroy();
  });

  it('saves a comment with an emoji where its preview is cut', async () => {
    for (const at of [139, 279]) {
      const body = `${'a'.repeat(at)}\u{1F600} and more`;
      const comment = await addComment(owner, { taskId, body });
      expect(comment.body).toBe(body);
      expect((await editComment(owner, comment.id, body)).body).toBe(body);
      const [logged] = await db
        .select({ after: activity.after })
        .from(activity)
        .where(and(eq(activity.entityId, comment.id), eq(activity.verb, 'comment.added')));
      expect(logged?.after).toEqual({ preview: 'a'.repeat(Math.min(at, 140)) });
    }
  });
});
