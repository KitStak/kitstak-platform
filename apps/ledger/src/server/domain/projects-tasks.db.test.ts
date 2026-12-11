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

  it('a collections follow up becomes a Projects task linked to the invoice, with no amount', async () => {
    if (!ready) return;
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
      `select source, target_type from pm.integration_events where org_id = $1`,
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
