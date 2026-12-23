/**
 * Round trip against the shared dev Postgres (DATABASE_URL, default the local kitstak DB):
 * create a task from a "CRM deal", read it back as linked work, emit a stage change and check
 * the queued automation event. Everything runs in one transaction that is rolled back.
 * Skipped when the database or the pm schema is not available.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { isRank } from '@kitstak/db/rank';
import {
  countLinkedWork,
  createTaskFromExternal,
  emitRecordStatusChange,
  linkProjectToRecord,
  listLinkedWork,
  listWritableProjects,
  removeLink,
  rowsOf,
  type BridgeExecutor,
} from './index';

const url = process.env.DATABASE_URL ?? 'postgres://postgres@localhost:5432/kitstak';
const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 1500 });

async function ready(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('pm.integration_events') is not null as ok",
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}

const available = await ready();
vi.setConfig({ testTimeout: 30_000 });
afterAll(() => pool.end());

class Rollback extends Error {}

describe.skipIf(!available)('pm-bridge (database)', () => {
  it('creates, reads, links and emits inside one rolled-back transaction', async () => {
    const db = drizzle(pool);
    await db
      .transaction(async (tx) => {
        const exec = tx as unknown as BridgeExecutor;
        const [actorRow] = rowsOf<{ org_id: string; user_id: string }>(
          await tx.execute(sql`select m.organization_id as org_id, m.user_id from core.member m
                                where m.role like '%owner%' or m.role like '%admin%' limit 1`),
        );
        expect(actorRow).toBeDefined();
        const actor = { orgId: actorRow!.org_id, userId: actorRow!.user_id };
        await tx.execute(
          sql`insert into core.entitlements(org_id,module,status,source) values(${actor.orgId}::uuid,'projects','active','manual') on conflict do nothing`,
        );
        const [project] = rowsOf<{ id: string }>(
          await tx.execute(sql`insert into pm.projects (org_id, key, name, position, owner_id)
                               values (${actor.orgId}::uuid, 'ZZBRG', 'Bridge test', 'a0', ${actor.userId}::uuid) returning id`),
        );
        await tx.execute(sql`insert into pm.statuses (org_id, project_id, name, category, position, is_default)
                             values (${actor.orgId}::uuid, ${project!.id}::uuid, 'To do', 'todo', 'a0', true),
                                    (${actor.orgId}::uuid, ${project!.id}::uuid, 'Done', 'done', 'a1', false)`);
        const urls = { projectsUrl: 'https://projects.example/' };
        const dealId = '00000000-0000-4000-8000-00000000beef';

        const writable = await listWritableProjects(exec, actor, { query: 'Bridge' });
        expect(writable.map((p) => p.key)).toContain('ZZBRG');
        expect(writable.find((p) => p.key === 'ZZBRG')?.statuses).toHaveLength(2);

        const created = await createTaskFromExternal(
          exec,
          actor,
          {
            projectId: project!.id,
            title: '  Send   onboarding kit ',
            description: 'Line one\nLine two',
            priority: 'high',
            dueDate: '2030-01-15',
            link: { type: 'crm_item', id: dealId, title: 'Acme renewal', status: 'Proposal' },
            source: 'crm',
          },
          urls,
        );
        expect(created.task.key).toBe('ZZBRG-1');
        expect(created.task.title).toBe('Send onboarding kit');
        expect(created.task.url).toBe('https://projects.example/p/ZZBRG/1');
        expect(created.task.status.name).toBe('To do');

        await linkProjectToRecord(exec, actor, project!.id, {
          type: 'crm_item',
          id: dealId,
          title: 'Acme renewal',
        });
        const work = await listLinkedWork(exec, actor, [{ type: 'crm_item', id: dealId }], urls);
        expect(work.tasks.map((t) => t.key)).toEqual(['ZZBRG-1']);
        expect(work.projects.map((p) => p.key)).toEqual(['ZZBRG']);
        expect(work.projects[0]!.progress).toMatchObject({ total: 1, done: 0, percent: 0 });
        expect(work.openTasks).toBe(1);

        const counts = await countLinkedWork(exec, actor, 'crm_item', [dealId]);
        expect(counts[dealId]).toEqual({ tasks: 1, openTasks: 1, projects: 1 });

        const emitted = await emitRecordStatusChange(exec, {
          orgId: actor.orgId,
          source: 'crm',
          target: { type: 'crm_item', id: dealId },
          status: 'Won',
          title: 'Acme renewal',
        });
        expect(emitted).toEqual({ linksUpdated: 2, queued: true });
        const events = rowsOf<{ kind: string; before_status: string | null; after_status: string | null }>(
          await tx.execute(sql`select kind,body->'payload'->>'before' before_status,body->'payload'->>'after' after_status from core.event_outbox
                                where org_id = ${actor.orgId}::uuid and (entity_id=${dealId} or body->'payload'->>'targetId'=${dealId}) order by created_at, kind`),
        );
        expect(events.map((e) => e.kind).sort()).toEqual(['crm_record.status_changed.v1', 'task.created.v1']);
        expect(events.find((e) => e.kind === 'crm_record.status_changed.v1')).toMatchObject({
          before_status: 'Proposal',
          after_status: 'Won',
        });

        // A long title with an emoji where the event cuts it (F-174).
        const longDeal = '00000000-0000-4000-8000-00000000be0f';
        await createTaskFromExternal(
          exec,
          actor,
          {
            projectId: project!.id,
            title: 'Long deal',
            link: { type: 'crm_item', id: longDeal, title: `${'a'.repeat(299)}\u{1F600} and more` },
            source: 'crm',
          },
          urls,
        );
        const [cut] = rowsOf<{ title: string }>(
          await tx.execute(sql`select body->'payload'->>'title' title from core.event_outbox
                                where org_id = ${actor.orgId}::uuid and body->'payload'->>'targetId' = ${longDeal}`),
        );
        expect(cut?.title).toBe('a'.repeat(299));

        // Same status again: links refresh, no duplicate event.
        expect(
          (
            await emitRecordStatusChange(exec, {
              orgId: actor.orgId,
              source: 'crm',
              target: { type: 'crm_item', id: dealId },
              status: 'Won',
            })
          ).queued,
        ).toBe(false);

        await removeLink(exec, actor, created.linkId);
        expect(
          (await listLinkedWork(exec, actor, [{ type: 'crm_item', id: dealId }], urls)).tasks,
        ).toHaveLength(0);

        await expect(
          createTaskFromExternal(
            exec,
            actor,
            {
              projectId: project!.id,
              title: ' ',
              link: { type: 'crm_item', id: dealId, title: 'x' },
              source: 'crm',
            },
            urls,
          ),
        ).rejects.toMatchObject({ code: 'VALIDATION' });
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  });

  // Production DUDE (fix list F-71): the last top level task holds 'z00023', which is not a valid
  // fractional-indexing key. Creating a task from a sibling app threw "invalid order key: z00023".
  it('creates a task after a task whose position is not a valid key', async () => {
    const db = drizzle(pool);
    await db
      .transaction(async (tx) => {
        const exec = tx as unknown as BridgeExecutor;
        const [org] = rowsOf<{ id: string }>(
          await tx.execute(
            sql`insert into core.organization (id, name, slug, created_at) values (gen_random_uuid(), 'Rank test', 'rank-test-' || substr(md5(random()::text), 1, 8), now()) returning id`,
          ),
        );
        const [user] = rowsOf<{ id: string }>(
          await tx.execute(sql`insert into core."user" (id, name, email, email_verified, created_at, updated_at)
                               values (gen_random_uuid(), 'Rank Owner', 'rank-' || substr(md5(random()::text), 1, 8) || '@bridge-test.example', true, now(), now()) returning id`),
        );
        await tx.execute(
          sql`insert into core.member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), ${org!.id}::uuid, ${user!.id}::uuid, 'owner', now())`,
        );
        const actor = { orgId: org!.id, userId: user!.id };
        const [project] = rowsOf<{ id: string }>(
          await tx.execute(sql`insert into pm.projects (org_id, key, name, position, owner_id, task_seq)
                               values (${actor.orgId}::uuid, 'DUDE', 'DUDE', 'a0', ${actor.userId}::uuid, 23) returning id`),
        );
        const [status] = rowsOf<{ id: string }>(
          await tx.execute(sql`insert into pm.statuses (org_id, project_id, name, category, position, is_default)
                               values (${actor.orgId}::uuid, ${project!.id}::uuid, 'To do', 'todo', 'a0', true) returning id`),
        );
        await tx.execute(sql`insert into pm.tasks (org_id, project_id, number, title, status_id, position)
                             values (${actor.orgId}::uuid, ${project!.id}::uuid, 22, 'Written outside the app', ${status!.id}::uuid, 'z00022'),
                                    (${actor.orgId}::uuid, ${project!.id}::uuid, 23, 'Written outside the app', ${status!.id}::uuid, 'z00023')`);

        const created = await createTaskFromExternal(
          exec,
          actor,
          {
            projectId: project!.id,
            title: 'Reorder liners',
            link: { type: 'crm_item', id: '00000000-0000-4000-8000-00000000f071', title: 'DUDE deal' },
            source: 'crm',
          },
          { projectsUrl: 'https://projects.example/' },
        );
        expect(created.task.key).toBe('DUDE-24');
        const [row] = rowsOf<{ position: string }>(
          await tx.execute(sql`select position from pm.tasks where id = ${created.task.id}::uuid`),
        );
        expect(row!.position > 'z00023').toBe(true);
        expect(isRank(row!.position)).toBe(true);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });
  });
});
