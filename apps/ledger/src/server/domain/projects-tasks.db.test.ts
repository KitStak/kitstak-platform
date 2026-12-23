/**
 * Ledger work as KitStak Projects tasks (docs/ledger/SPEC.md 9.5) on the real database: a collections
 * follow up and a close task become Projects tasks through @kitstak/pm-bridge, linked back with
 * `ledger_invoice` and `ledger_close_task` (Projects migration 0008), with no amount anywhere on the
 * task. Without Projects the answer is "not available" and nothing is written.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { auditLog, auditLogCsv } from './report-reads';
import { addCloseTask, closeMonthView } from '@/server/domain/close';
import {
  closeTaskLinks,
  makeCloseTaskInProjects,
  makeFollowUpTask,
  projectsForTasks,
} from '@/server/domain/projects-tasks';
import { isDomainError } from '@/server/errors';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

// DB-05: one activity verb can be made to fail, to prove what it shares a transaction with.
const failing = vi.hoisted(() => ({ verb: null as string | null }));
vi.mock('@/server/domain/activity', async (original) => {
  const real = await original<typeof import('@/server/domain/activity')>();
  return {
    ...real,
    logActivity: ((executor, ctx, input) => {
      if (input.verb === failing.verb) throw new Error(`forced failure of ${input.verb}`);
      return real.logActivity(executor, ctx, input);
    }) as typeof real.logActivity,
  };
});

const base = (await databaseReady()) && (await dbGuardStatus()).ready;
async function pmReady(org: TestOrg | null): Promise<boolean> {
  if (!org) return false;
  const [row] = await org.query<{ ok: boolean }>(
    `select to_regclass('pm.integration_links') is not null
        and exists (select 1 from pg_constraint where conname = 'integration_links_target_type_check' and pg_get_constraintdef(oid) like '%ledger_invoice%') as ok`,
  );
  return row?.ok === true;
}

const today = todayInZone('UTC');

describe.skipIf(!base)('Ledger tasks in Projects', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let projectId: string;
  let invoiceId: string;
  let invoiceNumber: string;
  let ready = false;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-projects');
    ready = await pmReady(org);
    owner = await org.member('owner', 'Tasks Owner');
    viewer = await org.member('member', 'Tasks Viewer');
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      viewer.userId,
      'viewer',
    ]);
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    if (ready) {
      const [project] = await org.query<{ id: string }>(
        `insert into pm.projects (org_id, key, name, position, owner_id) values ($1, 'MONEY', 'Money follow ups', 'a0', $2) returning id`,
        [org.orgId, owner.userId],
      );
      projectId = project!.id;
      await org.query(
        `insert into pm.statuses (org_id, project_id, name, category, position, is_default) values ($1, $2, 'To do', 'todo', 'a0', true), ($1, $2, 'Done', 'done', 'a1', false)`,
        [org.orgId, projectId],
      );
    }
    const [account] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4100'`,
      [org.orgId],
    );
    const customerId = await createCustomer(owner, {
      code: 'SUM',
      name: 'Summit Trail Gear',
      billingEmails: ['ap@summit.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: false,
      notes: null,
    });
    invoiceId = await createInvoiceDraft(owner, 'invoice', {
      customerId,
      issueDate: addDays(today, -40),
      termsId: null,
      dueDate: addDays(today, -10),
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description: 'Storage',
          quantity: '1',
          unitPrice: '1234.56',
          accountId: account!.id,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    await sendInvoice(owner, invoiceId, { email: false });
    const [row] = await org.query<{ number: string }>('select number from ledger.invoices where id = $1', [
      invoiceId,
    ]);
    invoiceNumber = row!.number;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('lists the projects this person may add tasks to', async () => {
    if (!ready) return;
    const choices = await projectsForTasks(owner);
    expect(choices.available).toBe(true);
    if (choices.available) {
      expect(choices.projects.map((p) => p.key)).toContain('MONEY');
      expect(choices.people.map((p) => p.name)).toContain('Tasks Owner');
    }
  });

  it('a collections follow up becomes a Projects task linked to the invoice, with no amount', async ({
    onTestFinished,
  }) => {
    if (!ready) return;
    onTestFinished(async () => {
      await org.query(
        "delete from core.entitlements where org_id=$1 and module='projects' and source='manual'",
        [org.orgId],
      );
    });
    await org.query(
      "insert into core.entitlements(org_id,module,status,source) values ($1,'projects','active','manual') on conflict do nothing",
      [org.orgId],
    );
    const made = await makeFollowUpTask(owner, invoiceId, {
      projectId,
      title: `Call Summit about ${invoiceNumber}`,
      assigneeId: owner.userId,
      dueDate: today,
    });
    expect(made.key).toMatch(/^MONEY-\d+$/);
    expect(made.url).toContain('/p/MONEY/');
    const [link] = await org.query<{
      target_type: string;
      target_id: string;
      cached_url: string;
      cached_title: string;
    }>(
      `select target_type, target_id, cached_url, cached_title from pm.integration_links where org_id = $1 and target_type = 'ledger_invoice'`,
      [org.orgId],
    );
    expect(link).toMatchObject({
      target_type: 'ledger_invoice',
      target_id: invoiceId,
      cached_url: `/invoices/${invoiceNumber}`,
    });
    const [task] = await org.query<{
      title: string;
      description: string;
      assignee_id: string;
      due_date: string;
    }>(`select t.title, t.description, t.assignee_id, t.due_date::text from pm.tasks t where t.org_id = $1`, [
      org.orgId,
    ]);
    expect(task!.assignee_id).toBe(owner.userId);
    expect(task!.due_date).toBe(today);
    // Never an amount: not in the title, the description or the cached link.
    for (const text of [task!.title, task!.description, link!.cached_title])
      expect(text).not.toMatch(/\$|1,?234/);
    const [event] = await org.query<{ source: string; target_type: string }>(
      `select body->'payload'->>'source' as source, body->'payload'->>'targetType' as target_type from core.event_outbox where org_id = $1 and kind='task.created.v1'`,
      [org.orgId],
    );
    expect(event).toEqual({ source: 'ledger', target_type: 'ledger_invoice' });
  });

  it('a close task becomes a Projects task once, and the close page shows its key', async () => {
    if (!ready) return;
    const month = today.slice(0, 7);
    const closeTaskId = await addCloseTask(owner, month, {
      title: 'Count the petty cash',
      ownerId: owner.userId,
      dueDate: today,
    });
    const made = await makeCloseTaskInProjects(owner, closeTaskId, {
      projectId,
      title: 'Count the petty cash',
      assigneeId: owner.userId,
      dueDate: today,
    });
    const view = await closeMonthView(owner, month);
    const task = view.tasks.find((row) => row.id === closeTaskId)!;
    expect(task.pmTaskId).toBeTruthy();
    const links = await closeTaskLinks(owner, [task.pmTaskId!]);
    expect(links.get(task.pmTaskId!)).toEqual(made);
    const [link] = await org.query<{ cached_url: string }>(
      `select cached_url from pm.integration_links where org_id = $1 and target_type = 'ledger_close_task'`,
      [org.orgId],
    );
    expect(link!.cached_url).toBe(`/close/${month}`);
    const again = await makeCloseTaskInProjects(owner, closeTaskId, {
      projectId,
      title: 'Again',
      assigneeId: null,
      dueDate: null,
    }).catch((error: unknown) => error);
    expect(isDomainError(again) && again.code).toBe('VALIDATION');
  });

  it('DB-05: a close task that fails to save its Projects task leaves no task in Projects', async ({
    skip,
  }) => {
    if (!ready) return skip('Projects integration links require the sibling schema');
    const month = today.slice(0, 7);
    const closeTaskId = await addCloseTask(owner, month, {
      title: 'File the sales tax',
      ownerId: owner.userId,
      dueDate: today,
    });
    const input = { projectId, title: 'File the sales tax', assigneeId: owner.userId, dueDate: today };
    const pmRows = async () =>
      (
        await org.query<{ tasks: number; links: number; signals: number }>(
          `select (select count(*)::int from pm.tasks where org_id = $1) as tasks,
                  (select count(*)::int from pm.integration_links where org_id = $1 and target_id = $2) as links,
                  (select count(*)::int from core.event_outbox where org_id = $1 and kind = 'task.created.v1') as signals`,
          [org.orgId, closeTaskId],
        )
      )[0]!;
    const before = await pmRows();
    failing.verb = 'close.task_in_projects';
    try {
      const failed = await makeCloseTaskInProjects(owner, closeTaskId, input).catch(
        (error: unknown) => error,
      );
      expect(String(failed)).toContain('forced failure');
    } finally {
      failing.verb = null;
    }
    // Nothing of the first step is left: no Projects task, link or signal, and the close task is free.
    expect(await pmRows()).toEqual(before);
    expect(
      await org.query('select pm_task_id from ledger.close_tasks where org_id = $1 and id = $2', [
        org.orgId,
        closeTaskId,
      ]),
    ).toEqual([{ pm_task_id: null }]);
    // The retry makes exactly one.
    const made = await makeCloseTaskInProjects(owner, closeTaskId, input);
    expect(made.key).toMatch(/^MONEY-\d+$/);
    expect(await pmRows()).toMatchObject({ tasks: before.tasks + 1, links: 1 });
  });

  it('DB-05: two clicks at once on a close task make one Projects task', async ({ skip }) => {
    if (!ready) return skip('Projects integration links require the sibling schema');
    const month = today.slice(0, 7);
    const closeTaskId = await addCloseTask(owner, month, {
      title: 'Review the accruals',
      ownerId: owner.userId,
      dueDate: today,
    });
    const input = { projectId, title: 'Review the accruals', assigneeId: null, dueDate: today };
    const results = await Promise.allSettled([
      makeCloseTaskInProjects(owner, closeTaskId, input),
      makeCloseTaskInProjects(owner, closeTaskId, input),
    ]);
    const made = results.filter((result) => result.status === 'fulfilled');
    const refused = results.filter((result) => result.status === 'rejected');
    expect(made).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(isDomainError(refused[0]!.reason) && refused[0]!.reason.code).toBe('VALIDATION');
    const links = await org.query<{ task_id: string }>(
      `select task_id from pm.integration_links where org_id = $1 and target_type = 'ledger_close_task' and target_id = $2`,
      [org.orgId, closeTaskId],
    );
    expect(links).toHaveLength(1);
    expect(
      await org.query('select pm_task_id from ledger.close_tasks where org_id = $1 and id = $2', [
        org.orgId,
        closeTaskId,
      ]),
    ).toEqual([{ pm_task_id: links[0]!.task_id }]);
    expect(
      await org.query(
        `select count(*)::int as n from ledger.activity where org_id = $1 and verb = 'close.task_in_projects' and entity_id = $2`,
        [org.orgId, closeTaskId],
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('DB-05: a follow up whose activity row fails leaves no task in Projects', async ({ skip }) => {
    if (!ready) return skip('Projects integration links require the sibling schema');
    const count = async () =>
      (
        await org.query<{ tasks: number; links: number }>(
          `select (select count(*)::int from pm.tasks where org_id = $1) as tasks,
                  (select count(*)::int from pm.integration_links where org_id = $1 and target_type = 'ledger_invoice') as links`,
          [org.orgId],
        )
      )[0]!;
    const before = await count();
    failing.verb = 'collections.task_made';
    try {
      const failed = await makeFollowUpTask(owner, invoiceId, {
        projectId,
        title: 'Chase the promise',
        assigneeId: null,
        dueDate: null,
      }).catch((error: unknown) => error);
      expect(String(failed)).toContain('forced failure');
    } finally {
      failing.verb = null;
    }
    expect(await count()).toEqual(before);
  });

  it('checks live Projects grants for open and closed months, picker, audit and CSV', async ({ skip }) => {
    if (!ready) return skip('Projects integration links require the sibling schema');
    const month = today.slice(0, 7);
    const input = { projectId, title: 'Check the drawer', assigneeId: null, dueDate: today };
    const closeId = await addCloseTask(owner, month, {
      title: input.title,
      ownerId: owner.userId,
      dueDate: today,
    });
    const made = await makeCloseTaskInProjects(owner, closeId, input);
    const followUp = await makeFollowUpTask(owner, invoiceId, input);
    const detail = async () => (await closeMonthView(owner, month)).tasks.find((t) => t.id === closeId)!;
    const linked = await detail();
    const id = linked.pmTaskId!;
    expect(id).toBeTruthy();
    expect(linked.pmTask).toEqual(made);
    expect(Object.keys(made).sort()).toEqual(['key', 'url']);
    const links = (ctx: DomainContext) => closeTaskLinks(ctx, [id]);
    expect(await links({ ...owner, actorKind: 'system' })).toEqual(new Map());
    const initialFlags = process.env.KITSTAK_CORE_ROLE_APPS;
    const [other] = await org.query<{ id: string }>(
      "insert into pm.projects (org_id,key,name,position) values ($1,'ELSE','Other','a2') returning id",
      [org.orgId],
    );
    const keys = async () => JSON.stringify((await auditLog(owner, {})).rows.map((row) => row.meta));
    const hidden = async () => {
      expect(await links(owner)).toEqual(new Map());
      const task = await detail();
      expect(task).toMatchObject({ pmTaskId: null, canLinkProjectTask: false });
      expect(JSON.stringify(task)).not.toContain(id);
      expect(task.pmTask).toBeUndefined();
      const page = await auditLog(owner, {});
      expect(
        page.rows.find((row) => row.entityId === closeId && row.verb === 'close.task_in_projects')?.meta,
      ).toEqual({ month });
      const csv = (await auditLogCsv(owner, {})).csv;
      for (const key of [made.key, followUp.key]) {
        expect(JSON.stringify(page)).not.toContain(key);
        expect(csv).not.toContain(key);
      }
    };
    try {
      await org.query("update pm.projects set visibility='private' where id=$1", [projectId]);
      expect(await links(viewer)).toEqual(new Map());
      await org.query("update pm.projects set visibility='org' where id=$1", [projectId]);
      expect((await links(viewer)).get(id)).toEqual(made);
      await org.query(
        "update core.member set role='member,deactivated:viewer' where organization_id=$1 and user_id=$2",
        [org.orgId, viewer.userId],
      );
      expect(await links(viewer)).toEqual(new Map());
      expect(await projectsForTasks(viewer)).toEqual({ available: false });
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values ($1,$2,'projects','projects.owner',$3)",
        [org.orgId, owner.userId, { project: [other!.id] }],
      );
      await hidden();
      // A frozen checklist retains its source ID. It must use current grants when rendered.
      const frozen = { id: closeId, title: 'Saved title', pmTaskId: id, doneAt: null };
      await org.query(
        "update ledger.periods set status='closed', closed_at=now(), checklist=$3 where org_id=$1 and period_month=$2 returning id",
        [org.orgId, month + '-01', { tasks: [frozen], steps: [] }],
      );
      expect((await detail()).title).toBe('Saved title');
      await hidden();
      const choices = await projectsForTasks(owner);
      expect(JSON.stringify(choices)).not.toContain(projectId);
      await org.query(
        "update core.member_roles set scopes=$3 where org_id=$1 and user_id=$2 and app='projects'",
        [org.orgId, owner.userId, { project: [projectId] }],
      );
      expect((await links(owner)).get(id)).toEqual(made);
      expect((await detail()).pmTaskId).toBe(id);
      const visible = await keys();
      expect(visible).toContain(made.key);
      expect(visible).toContain(followUp.key);
      expect((await auditLogCsv(owner, {})).csv).toContain(made.key);
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='projects'", [
        org.orgId,
        owner.userId,
      ]);
      await hidden();
      expect(await projectsForTasks(owner)).toEqual({ available: false });
      expect(
        await org.query(
          "select checklist->'tasks'->0->>'pmTaskId' as id from ledger.periods where org_id=$1 and period_month=$2",
          [org.orgId, month + '-01'],
        ),
      ).toEqual([{ id }]);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', initialFlags);
      await org.query("update core.member set role='member' where organization_id=$1 and user_id=$2", [
        org.orgId,
        viewer.userId,
      ]);
      await org.query("update pm.projects set visibility='org' where id=$1", [projectId]);
    }
  });

  it('refuses a person without the right, and a project in another workspace', async () => {
    if (!ready) return;
    const refused = await makeFollowUpTask(viewer, invoiceId, {
      projectId,
      title: 'Nope',
      assigneeId: null,
      dueDate: null,
    }).catch((error: unknown) => error);
    expect(isDomainError(refused) && refused.code).toBe('FORBIDDEN');
    const foreign = await makeFollowUpTask(owner, invoiceId, {
      projectId: '00000000-0000-4000-8000-000000000001',
      title: 'Nope',
      assigneeId: null,
      dueDate: null,
    }).catch((error: unknown) => error);
    expect(isDomainError(foreign)).toBe(true);
  });

  it('without Projects: not available, and nothing is written', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(await projectsForTasks(owner)).toEqual({ available: false });
      const refused = await makeFollowUpTask(owner, invoiceId, {
        projectId: projectId ?? '00000000-0000-4000-8000-000000000001',
        title: 'x',
        assigneeId: null,
        dueDate: null,
      }).catch((error: unknown) => error);
      expect(isDomainError(refused) && refused.code).toBe('CONFLICT');
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      vi.stubEnv('NODE_ENV', 'test');
    }
  });
});
