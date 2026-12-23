/**
 * Ledger work as KitStak Projects tasks (docs/ledger/SPEC.md 9.5). A collections follow up ("Make a
 * task" on a customer) and a month end close task become Projects tasks through
 * `@kitstak/pm-bridge` `createTaskFromExternal`, linked back with `ledger_invoice` or
 * `ledger_close_task`, with an owner and a due date and never an amount (Projects shows nothing with
 * money). The task's chip in Projects opens the invoice or the close in Ledger.
 *
 * Fail soft: without the Projects entitlement or the `pm` schema, `projectsForTasks` answers
 * `available: false` and the buttons are hidden. Making a task writes into Projects, so it needs full
 * access; a view only Projects (CR-4) still shows the chips of tasks already made (`closeTaskLinks`). The pm schema has no Ledger policy, so the reads
 * and the write run `asSystem`, always with this workspace's org id and the signed in person as the
 * actor (the bridge checks they may add tasks to the project they picked).
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { sql } from 'drizzle-orm';
import {
  createTaskFromExternal,
  isBridgeError,
  listOrgPeople,
  listWritableProjects,
  pmAvailability,
  projectViewer,
  visibleProjects,
  type BridgeExecutor,
  type BridgeLinkSnapshot,
} from '@kitstak/pm-bridge';
import { db, narrowToWorkspace, type Transaction } from '@/server/db';
import { asSystem, scoped, withOrg } from '@/server/db/scope';
import { appUrls } from '@/server/env';
import { DomainError, forbidden, invalid, notFound } from '@/server/errors';
import { orgSiblingLevel } from '@/server/entitlements';
import type { SiblingUse } from '@kitstak/entitlements';
import { monthLabel } from '@/features/close/months';
import { formatIsoDate } from '@/lib/dates';
import { requireRight } from './access';
import { logActivity } from './activity';
import { actorUserId, isUuid, type DomainContext } from './_shared';

const bridgeDb = (): BridgeExecutor => db as unknown as BridgeExecutor;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ProjectChoice {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface PersonChoice {
  readonly id: string;
  readonly name: string;
}

export type ProjectsForTasks =
  | { readonly available: false }
  | {
      readonly available: true;
      readonly projects: readonly ProjectChoice[];
      readonly people: readonly PersonChoice[];
    };

export interface MadeTask {
  readonly key: string;
  readonly url: string;
}

function softFail(where: string): void {
  // A database error may include task keys and invoice identifiers from query parameters.
  console.error(`[ledger] Projects read failed (${where})`);
}

/** True when the workspace may use Projects this way and the database has its tables. Never throws. */
export const projectsAvailable = scoped(async function projectsAvailable(
  ctx: DomainContext,
  use: SiblingUse = 'write',
): Promise<boolean> {
  try {
    if ((await orgSiblingLevel(ctx.orgId, ...integration('ledger.projects.tasks', use))) === 'off')
      return false;
    const state = await asSystem('sibling read: is the pm schema installed (Ledger tasks in Projects)', () =>
      pmAvailability(bridgeDb()),
    );
    return state.installed;
  } catch {
    softFail('availability');
    return false;
  }
});

/** The projects this person may add tasks to, and the people to give a task to. */
export const projectsForTasks = scoped(async function projectsForTasks(
  ctx: DomainContext,
): Promise<ProjectsForTasks> {
  const userId = actorUserId(ctx);
  if (!userId || !(await projectsAvailable(ctx))) return { available: false };
  try {
    return await asSystem(
      'sibling read: writable Projects and assignees for this workspace member',
      async (): Promise<ProjectsForTasks> => {
        const actor = { orgId: ctx.orgId, userId };
        if (!(await projectViewer(bridgeDb(), actor))) return { available: false };
        const projects = await listWritableProjects(bridgeDb(), actor, { limit: 100 });
        const people = projects.length ? await listOrgPeople(bridgeDb(), ctx.orgId) : [];
        return {
          available: true,
          projects: projects.map((row) => ({ id: row.id, key: row.key, name: row.name })),
          people: people.map((row) => ({ id: row.id, name: row.name || row.email })),
        };
      },
    );
  } catch {
    softFail('projects');
    return { available: false };
  }
});

interface TaskInput {
  readonly projectId: string;
  readonly title: string;
  readonly assigneeId: string | null;
  readonly dueDate: string | null;
}

function checkInput(input: TaskInput): { readonly title: string } {
  if (!isUuid(input.projectId)) throw invalid('Pick a project.', { projectId: 'Pick a project.' });
  const title = input.title.replace(/\s+/g, ' ').trim();
  if (!title || title.length > 200)
    throw invalid('Give the task a short name.', { title: 'Needed, up to 200 letters.' });
  if (input.assigneeId !== null && !isUuid(input.assigneeId))
    throw invalid('Pick the person again.', { assigneeId: 'Pick someone.' });
  if (input.dueDate !== null && !ISO_DATE.test(input.dueDate))
    throw invalid('Pick a real due date.', { dueDate: 'Pick a date.' });
  return { title };
}

/**
 * Runs the bridge write; its plain errors become Ledger errors the screen can show.
 *
 * ONE transaction and one connection, like a draft from a WMS bill (`applyBillWithReceipt`): it
 * starts as the owner (the pm schema has no Ledger policy), `steps.hold` locks and rechecks the
 * Ledger row the task is for (always by this workspace's org id), the bridge writes the task and its
 * link on the same transaction (its own transaction is a savepoint there), then the transaction
 * narrows to this workspace's plain role (`narrowToWorkspace`) and `steps.record` writes Ledger's
 * side. The Projects task, Ledger's link to it and the activity row commit together or not at all.
 */
async function makeTask(
  ctx: DomainContext,
  input: TaskInput & { readonly description: string; readonly link: BridgeLinkSnapshot },
  steps: {
    readonly hold?: (tx: Transaction) => Promise<void>;
    readonly record: (tx: Transaction, made: MadeTask & { id: string }) => Promise<unknown>;
  },
): Promise<MadeTask & { id: string }> {
  const userId = actorUserId(ctx);
  if (!userId) throw forbidden('Only a signed in person can make a task in Projects.');
  if (!(await projectsAvailable(ctx)))
    throw new DomainError('CONFLICT', 'KitStak Projects is not set up for this workspace.');
  try {
    return await asSystem(
      'sibling write: a task in this workspace own Projects project, by the signed in person (the pm schema has no Ledger policy)',
      () =>
        db.transaction(async (tx) => {
          await steps.hold?.(tx);
          const created = await createTaskFromExternal(
            tx as unknown as BridgeExecutor,
            { orgId: ctx.orgId, userId },
            {
              projectId: input.projectId,
              title: input.title,
              description: input.description,
              assigneeId: input.assigneeId,
              dueDate: input.dueDate,
              link: input.link,
              source: 'ledger',
            },
            { projectsUrl: appUrls().projects },
          );
          const made = { id: created.task.id, key: created.task.key, url: created.task.url };
          await narrowToWorkspace(tx, ctx.orgId);
          await withOrg(ctx.orgId, () => steps.record(tx, made));
          return made;
        }),
    );
  } catch (error) {
    if (isBridgeError(error)) {
      if (error.code === 'FORBIDDEN') throw forbidden(error.message);
      if (error.code === 'NOT_FOUND') throw notFound('That project');
      throw invalid(error.message, error.fields ? { ...error.fields } : undefined);
    }
    throw error;
  }
}

/**
 * "Make a task" on a customer in Collections: a Projects task about one open invoice (the call to
 * make, the promise to chase). The task names the invoice and customer, never an amount.
 */
export const makeFollowUpTask = scoped(async function makeFollowUpTask(
  ctx: DomainContext,
  invoiceId: string,
  input: TaskInput,
): Promise<MadeTask> {
  await requireRight(ctx, 'collections:manage');
  if (!isUuid(invoiceId)) throw notFound('That invoice');
  const { title } = checkInput(input);
  const found = await db.execute<{
    id: string;
    number: string | null;
    customer: string;
    status: string;
    due_date: string | null;
  }>(
    sql`select i.id, i.number, coalesce(c.name, 'Customer') as customer, i.status, i.due_date::text
          from ledger.invoices i left join core.customers c on c.id = i.customer_id
         where i.org_id = ${ctx.orgId}::uuid and i.id = ${invoiceId}::uuid and i.kind = 'invoice' and i.deleted_at is null`,
  );
  const invoice = found.rows[0];
  if (!invoice || !invoice.number) throw notFound('That invoice');
  const made = await makeTask(
    ctx,
    {
      ...input,
      title,
      description: `Follow up with ${invoice.customer} about invoice ${invoice.number}${invoice.due_date ? `, due ${formatIsoDate(invoice.due_date)}` : ''}. Open it in KitStak Ledger for the amounts.`,
      link: {
        type: 'ledger_invoice',
        id: invoice.id,
        title: `${invoice.number} · ${invoice.customer}`,
        status: invoice.status === 'partially_paid' ? 'Partly paid' : invoice.status,
        url: `/invoices/${encodeURIComponent(invoice.number)}`,
      },
    },
    {
      record: (tx, task) =>
        logActivity(tx, ctx, {
          verb: 'collections.task_made',
          entityType: 'invoice',
          entityId: invoice.id,
          meta: { task: task.key },
        }),
    },
  );
  return { key: made.key, url: made.url };
});

/**
 * A month end close task in Projects: the close task gets its Projects task id, and the Projects task
 * links back to the close. The owner and the due date carry over unless the person picks others.
 */
export const makeCloseTaskInProjects = scoped(async function makeCloseTaskInProjects(
  ctx: DomainContext,
  closeTaskId: string,
  input: TaskInput,
): Promise<MadeTask> {
  await requireRight(ctx, 'period:close');
  if (!isUuid(closeTaskId)) throw notFound('That task');
  const { title } = checkInput(input);
  const found = await db.execute<{
    id: string;
    month: string;
    title: string;
    done_at: string | null;
    pm_task_id: string | null;
  }>(
    sql`select id, to_char(period_month, 'YYYY-MM') as month, title, done_at::text, pm_task_id from ledger.close_tasks
         where org_id = ${ctx.orgId}::uuid and id = ${closeTaskId}::uuid`,
  );
  const task = found.rows[0];
  if (!task) throw notFound('That task');
  if (task.pm_task_id) throw invalid('This close task already has a Projects task.');
  const made = await makeTask(
    ctx,
    {
      ...input,
      title,
      description: `Part of closing ${monthLabel(task.month)} in KitStak Ledger. Tick it done on the close page when it is finished.`,
      link: {
        type: 'ledger_close_task',
        id: task.id,
        title: `Close ${monthLabel(task.month)}: ${task.title}`,
        status: task.done_at ? 'Done' : 'Open',
        url: `/close/${task.month}`,
      },
    },
    {
      // The close task is held until the Projects task and its id here commit: a second click waits,
      // then finds the task it already has.
      hold: async (tx) => {
        const held = await tx.execute<{ pm_task_id: string | null }>(
          sql`select pm_task_id from ledger.close_tasks where org_id = ${ctx.orgId}::uuid and id = ${task.id}::uuid for update`,
        );
        if (!held.rows[0]) throw notFound('That task');
        if (held.rows[0].pm_task_id) throw invalid('This close task already has a Projects task.');
      },
      record: async (tx, pmTask) => {
        await tx.execute(
          sql`update ledger.close_tasks set pm_task_id = ${pmTask.id}, updated_at = now() where org_id = ${ctx.orgId}::uuid and id = ${task.id}::uuid`,
        );
        await logActivity(tx, ctx, {
          verb: 'close.task_in_projects',
          entityType: 'close_task',
          entityId: task.id,
          meta: { month: task.month, task: pmTask.key },
        });
      },
    },
  );
  return { key: made.key, url: made.url };
});

// The Ledger database guard does not scope the sibling schema. Check both sides
// of the join and resolve the actor's current Projects grants on every read.
type AuditTaskRef = { id: string; target: string; entity: string; key: string };
async function visibleTasks(
  ctx: DomainContext,
  lookup: { ids: string[] } | { events: readonly AuditTaskRef[] },
) {
  const userId = actorUserId(ctx);
  if (!userId || !(await projectsAvailable(ctx, 'read'))) return [];
  try {
    return await asSystem('sibling read: Projects tasks visible to the signed in Ledger member', async () => {
      const viewer = await projectViewer(bridgeDb(), { orgId: ctx.orgId, userId });
      if (!viewer) return [];
      const audit = 'events' in lookup;
      const rows = await db.execute<{ id: string; key: string; number: number }>(
        sql`select ${audit ? sql`e.id` : sql`t.id::text`} as id,p.key,t.number
             from pm.tasks t join pm.projects p on p.id=t.project_id and p.org_id=t.org_id
             ${
               audit
                 ? sql`join pm.integration_links l on l.org_id=t.org_id and l.task_id=t.id
                  join jsonb_to_recordset(${JSON.stringify(lookup.events)}::jsonb) e(id text,target text,entity text,key text)
                  on e.target=l.target_type and e.entity=l.target_id and e.key=(p.key || '-' || t.number::text)`
                 : sql``
             }
        where t.org_id=${ctx.orgId}::uuid and t.deleted_at is null and ${visibleProjects(viewer, userId)}
          ${audit ? sql`` : sql`and t.id=any(${sql.param(lookup.ids)}::uuid[])`}`,
      );
      return rows.rows;
    });
  } catch {
    softFail('visible tasks');
    return [];
  }
}

/** The Projects task key and link for close tasks that have one (the chip on the close page). */
export const closeTaskLinks = scoped(async function closeTaskLinks(
  ctx: DomainContext,
  pmTaskIds: readonly string[],
): Promise<ReadonlyMap<string, MadeTask>> {
  const ids = [...new Set(pmTaskIds.filter(isUuid))];
  if (!ids.length) return new Map();
  const rows = await visibleTasks(ctx, { ids });
  const base = appUrls().projects;
  return new Map(
    rows.map((row) => [
      row.id,
      { key: `${row.key}-${row.number}`, url: `${base}/p/${row.key}/${row.number}` },
    ]),
  );
});

// A task number can be reused after deletion. Match the Ledger record as well as the key.
export const visibleAuditTaskEvents = scoped(async function visibleAuditTaskEvents(
  ctx: DomainContext,
  events: readonly AuditTaskRef[],
): Promise<ReadonlySet<string>> {
  if (!events.length) return new Set();
  const rows = await visibleTasks(ctx, { events });
  return new Set(rows.map((row) => row.id));
});
