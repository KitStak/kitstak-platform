/**
 * The org's own month end tasks (docs/ledger/SPEC.md 4.11, Settings "Close checklist"): a title,
 * an owner and a due day of the next month. Each active row becomes a task on every month's close
 * checklist the first time that month is opened, and its owner ticks it done.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { invalid, notFound } from '@/server/errors';
import { requireRight } from './access';
import { logActivity } from './activity';
import { isUuid, type DomainContext } from './_shared';

export interface CloseTemplateRow {
  readonly id: string;
  readonly title: string;
  readonly ownerId: string | null;
  readonly ownerName: string | null;
  readonly dueDay: number;
  readonly position: number;
  readonly active: boolean;
}

export interface CloseTemplateData {
  readonly rows: readonly CloseTemplateRow[];
  readonly people: readonly { readonly id: string; readonly name: string }[];
}

export const closeTemplate = scoped(async function closeTemplate(
  ctx: DomainContext,
): Promise<CloseTemplateData> {
  await requireRight(ctx, 'money:read');
  const [rows, people] = await Promise.all([
    db.execute<{
      id: string;
      title: string;
      owner_id: string | null;
      owner: string | null;
      due_day: number;
      position: number;
      active: boolean;
    }>(
      sql`select t.id, t.title, t.owner_id, u.name as owner, t.due_day, t.position, t.active
            from ledger.close_task_templates t left join core."user" u on u.id = t.owner_id
           where t.org_id = ${ctx.orgId}::uuid order by t.active desc, t.position, t.created_at`,
    ),
    db.execute<{ id: string; name: string }>(
      sql`select u.id, u.name from core.member m join core."user" u on u.id = m.user_id where m.organization_id = ${ctx.orgId}::uuid and lower(m.role) !~ '(^|,)[[:space:]]*deactivated:' order by u.name`,
    ),
  ]);
  return {
    rows: rows.rows.map((row) => ({
      id: row.id,
      title: row.title,
      ownerId: row.owner_id,
      ownerName: row.owner,
      dueDay: row.due_day,
      position: row.position,
      active: row.active,
    })),
    people: people.rows,
  };
});

export interface CloseTemplateInput {
  readonly title: string;
  readonly ownerId: string | null;
  readonly dueDay: number;
}

function check(input: CloseTemplateInput): { title: string; ownerId: string | null; dueDay: number } {
  const title = input.title.trim();
  if (!title || title.length > 160)
    throw invalid('Give the task a short title.', { title: 'Needed, up to 160 letters.' });
  if (input.ownerId !== null && !isUuid(input.ownerId))
    throw invalid('Pick the owner again.', { ownerId: 'Pick someone.' });
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 28)
    throw invalid('The due day is 1 to 28.', { dueDay: '1 to 28.' });
  return { title, ownerId: input.ownerId, dueDay: input.dueDay };
}

async function assertPerson(ctx: DomainContext, ownerId: string | null): Promise<void> {
  if (!ownerId) return;
  const found = await db.execute<{ ok: boolean }>(
    sql`select exists (select 1 from core.member where organization_id = ${ctx.orgId}::uuid and user_id = ${ownerId}::uuid) as ok`,
  );
  if (!found.rows[0]?.ok)
    throw invalid('That person is not in this workspace.', { ownerId: 'Pick someone here.' });
}

export const saveCloseTemplate = scoped(async function saveCloseTemplate(
  ctx: DomainContext,
  id: string | null,
  input: CloseTemplateInput,
): Promise<string> {
  await requireRight(ctx, 'settings:manage');
  const data = check(input);
  await assertPerson(ctx, data.ownerId);
  return db.transaction(async (tx) => {
    if (id) {
      if (!isUuid(id)) throw notFound('That task');
      const updated = await tx.execute<{ id: string }>(
        sql`update ledger.close_task_templates set title = ${data.title}, owner_id = ${data.ownerId}, due_day = ${data.dueDay}, updated_at = now()
             where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid returning id`,
      );
      if (!updated.rows[0]) throw notFound('That task');
      await logActivity(tx, ctx, {
        verb: 'settings.changed',
        entityType: 'close_task_template',
        entityId: id,
        after: data,
      });
      return id;
    }
    const inserted = await tx.execute<{ id: string }>(
      sql`insert into ledger.close_task_templates (org_id, title, owner_id, due_day, position)
          values (${ctx.orgId}::uuid, ${data.title}, ${data.ownerId}, ${data.dueDay},
                  (select coalesce(max(position) + 1, 0) from ledger.close_task_templates where org_id = ${ctx.orgId}::uuid)) returning id`,
    );
    const newId = inserted.rows[0]!.id;
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'close_task_template',
      entityId: newId,
      after: data,
    });
    return newId;
  });
});

export const setCloseTemplateActive = scoped(async function setCloseTemplateActive(
  ctx: DomainContext,
  id: string,
  active: boolean,
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (!isUuid(id)) throw notFound('That task');
  await db.transaction(async (tx) => {
    const updated = await tx.execute<{ id: string }>(
      sql`update ledger.close_task_templates set active = ${active}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid returning id`,
    );
    if (!updated.rows[0]) throw notFound('That task');
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'close_task_template',
      entityId: id,
      after: { active },
    });
  });
});

/** Moves a task one place up or down in the list. */
export const moveCloseTemplate = scoped(async function moveCloseTemplate(
  ctx: DomainContext,
  id: string,
  direction: 'up' | 'down',
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (!isUuid(id)) throw notFound('That task');
  await db.transaction(async (tx) => {
    const rows = await tx.execute<{ id: string }>(
      sql`select id from ledger.close_task_templates where org_id = ${ctx.orgId}::uuid and active order by position, created_at for update`,
    );
    const ids = rows.rows.map((row) => row.id);
    const index = ids.indexOf(id);
    if (index < 0) throw notFound('That task');
    const swap = direction === 'up' ? index - 1 : index + 1;
    if (swap < 0 || swap >= ids.length) return;
    const order = [...ids];
    [order[index], order[swap]] = [order[swap]!, order[index]!];
    for (const [position, rowId] of order.entries()) {
      await tx.execute(
        sql`update ledger.close_task_templates set position = ${position}, updated_at = now() where id = ${rowId}::uuid`,
      );
    }
  });
});
