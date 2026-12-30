/**
 * Home "Your customers today": one row per customer behind the viewer's active projects, with the
 * CRM deal (stage, close date), the warehouse picture (late receipts, exceptions) and open work,
 * plus "mismatches" no single app can see on its own (deal won but tasks still open, receipts
 * late while work waits on them). Built from `customer360` per project, so every number agrees
 * with the project Overview. Fails soft: no CRM/WMS means an empty list.
 */
import { crmRead, singleAccountId } from '@kitstak/db/crm-read';
import { CRM_RECORD_NAME } from '@kitstak/db/crm-viewer';
import 'server-only';
import { isLostStage } from '@kitstak/programs-engine/deal';
import { displayText } from '@kitstak/ui/text';
import { and, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { db } from '@/server/db';
import { integrationLinks } from '@/server/db/schema';
import type { DomainContext } from '@/server/domain/_shared';
import { listProjects } from '@/server/domain';
import { crmItemUrl, getCrmItems } from './crm';
import { crmItemsVisible } from './crm-viewer';
import { customer360, toCustomerProgram, type Customer360, type CustomerProgram } from './customer360';
import { integrationAvailability } from './detect';
import { closedDealTaskNeedsReview } from '@/lib/closed-deal-review';
import type { ProgramListItemDTO } from '@/lib/program-types';

export interface CustomerPulseRow {
  readonly key: string;
  readonly customerName: string;
  readonly customerUrl: string | null;
  readonly projects: readonly {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly openTasks: number;
    readonly overdue: number;
  }[];
  readonly deal: {
    readonly name: string;
    readonly stage: string | null;
    readonly outcome: 'won' | 'lost' | 'open';
    readonly closeDate: string | null;
    readonly amount: number | null;
    readonly currency: string | null;
    readonly url: string;
  } | null;
  readonly lateReceipts: number;
  readonly exceptions: number;
  readonly openOrders: number;
  readonly receiptsUrl: string | null;
  readonly exceptionsUrl: string | null;
  readonly risks: readonly {
    readonly id: string;
    readonly tone: 'danger' | 'warning';
    readonly text: string;
    readonly href: string | null;
  }[];
  /** This customer's live programs (docs/programs/SPEC.md 4.1), the program directory's numbers. */
  readonly programs: readonly CustomerProgram[];
}

/**
 * One mismatch, always read as: customer, then the fact, then the project work it affects.
 * `text` is the same sentence flattened (screen readers, older clients).
 */
export interface CustomerMismatch {
  readonly id: string;
  readonly kind: 'deal-closed-task-open' | 'deal-lost-project-open' | 'receipts-late';
  readonly tone: 'danger' | 'warning';
  readonly customer: string | null;
  readonly fact: string;
  /** The open task this is about (task mismatches), else null. */
  readonly task: {
    readonly id: string;
    readonly ref: string;
    readonly title: string;
    readonly href: string;
  } | null;
  /** The project(s) this is about, e.g. "APX has 7 open tasks". */
  readonly work: string;
  readonly projectHref: string;
  readonly dealUrl: string | null;
  readonly receiptsUrl: string | null;
  readonly text: string;
  /** In-app link (task or project). */
  readonly href: string;
}

export interface CustomerPulse {
  readonly available: { readonly crm: boolean; readonly wms: boolean };
  /** What the card can honestly promise: CRM deals exist, warehouse data is connected. */
  readonly sources: { readonly deals: boolean; readonly warehouse: boolean };
  readonly rows: readonly CustomerPulseRow[];
  readonly mismatches: readonly CustomerMismatch[];
}

const CUSTOMER_TYPES = ['core_customer', 'crm_account', 'crm_item'] as const;
const MAX_PROJECTS = 8;

/** KitStak copy never shows em or en dashes; CRM names sometimes carry them. */
const undash = (text: string) => displayText(text, '');

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Frontier Aerospace: Pilot" or "Frontier Aerospace · Pilot" for account "Frontier Aerospace" reads "Pilot". */
export function dealTitleWithoutCustomer(dealName: string, customer: string | null): string {
  const name = undash(dealName).trim();
  if (!customer) return name;
  const lower = name.toLowerCase();
  const prefix = customer.trim().toLowerCase();
  if (!prefix || !lower.startsWith(prefix)) return name;
  const rest = name.slice(prefix.length).replace(/^\s*(?:[:·|/,]|-{1,2}|[—–])\s*/, '');
  return rest === name.slice(prefix.length) || rest.trim() === '' ? name : rest.trim();
}

export function mismatchText(m: Pick<CustomerMismatch, 'customer' | 'fact' | 'task' | 'work'>): string {
  const tail = m.task ? `Is ${m.task.ref} ${m.task.title} still needed?` : m.work;
  return [m.customer, m.fact, tail].filter(Boolean).join(' · ');
}

const EMPTY = { rows: [], mismatches: [] } as const;

export async function customerPulse(ctx: DomainContext): Promise<CustomerPulse> {
  const available = await integrationAvailability(ctx, 'read');
  const sources = { deals: available.crm && (await orgHasDeals(ctx)), warehouse: available.wms };
  if (!available.crm && !available.wms) return { available, sources, ...EMPTY };
  const projects = (await listProjects(ctx)).filter(
    (project) => project.status !== 'completed' && project.status !== 'archived',
  );
  const programs = await livePrograms(ctx);
  if (projects.length === 0 && programs.length === 0) return { available, sources, ...EMPTY };
  const linked =
    projects.length === 0
      ? []
      : await db
          .selectDistinct({ projectId: integrationLinks.projectId })
          .from(integrationLinks)
          .where(
            and(
              sql`${integrationLinks.orgId} = ${ctx.orgId}`,
              isNull(integrationLinks.taskId),
              isNotNull(integrationLinks.projectId),
              inArray(integrationLinks.targetType, [...CUSTOMER_TYPES]),
              inArray(
                integrationLinks.projectId,
                projects.map((project) => project.id),
              ),
            ),
          );
  const linkedIds = new Set(linked.map((row) => row.projectId));
  const candidates = projects
    .filter((project) => project.crmCustomerId || project.crmItemId || linkedIds.has(project.id))
    .slice(0, MAX_PROJECTS);

  const pictures = await Promise.all(
    candidates.map(async (project) => ({
      project,
      c360: await customer360(ctx, project, { recentOrders: false }).catch((): Customer360 | null => null),
    })),
  );

  const byCustomer = new Map<string, { -readonly [K in keyof CustomerPulseRow]: CustomerPulseRow[K] }>();
  const mismatches: CustomerMismatch[] = [];
  const lateByCustomer = new Map<
    string,
    { late: number; name: string; receiptsUrl: string | null; projects: { key: string; openTasks: number }[] }
  >();
  for (const { project, c360 } of pictures) {
    if (!c360 || (!c360.customer && !c360.account && !c360.crm?.headline)) continue;
    const name = undash(
      c360.customer?.name ?? c360.account?.name ?? c360.crm?.headline?.name ?? project.name,
    );
    const key = c360.customer?.id ?? c360.account?.id ?? `project:${project.id}`;
    const openTasks = Math.max(0, project.progress.total - project.progress.done);
    const headline = c360.crm?.headline ?? null;
    const row = byCustomer.get(key) ?? {
      key,
      customerName: name,
      customerUrl: c360.account?.url ?? c360.wms?.clientUrl ?? null,
      projects: [],
      deal: headline
        ? {
            name: dealTitleWithoutCustomer(headline.name, name),
            stage: headline.stage,
            outcome: headline.outcome,
            closeDate: headline.closeDate,
            amount: headline.amount,
            currency: headline.currency,
            url: headline.url,
          }
        : null,
      lateReceipts: c360.wms?.lateReceipts ?? 0,
      exceptions: c360.wms?.exceptions ?? 0,
      openOrders: c360.wms?.openOrders ?? 0,
      receiptsUrl: c360.wms?.receiptsUrl ?? null,
      exceptionsUrl: c360.wms?.exceptionsUrl ?? null,
      risks: [],
      programs: [],
    };
    row.projects = [
      ...row.projects,
      { id: project.id, key: project.key, name: project.name, openTasks, overdue: project.progress.overdue },
    ];
    row.risks = [
      ...row.risks,
      ...c360.risks
        .filter((risk) => !row.risks.some((seen) => seen.id === risk.id))
        .map(({ id, tone, text, href }) => ({ id, tone, text, href })),
    ];
    byCustomer.set(key, row);

    // A won deal with an open delivery project is normal, so only a lost deal is a project-level mismatch.
    if (headline?.outcome === 'lost' && openTasks > 0) {
      const lost = {
        customer: name,
        fact: `Deal ${dealTitleWithoutCustomer(headline.name, name)} is ${headline.stage ?? 'Lost'}`,
        task: null,
        work: `${project.key} has ${plural(openTasks, 'open task', 'open tasks')}`,
      };
      mismatches.push({
        id: `lost:${project.id}`,
        kind: 'deal-lost-project-open',
        tone: 'danger',
        ...lost,
        projectHref: `/p/${project.key}`,
        dealUrl: headline.url,
        receiptsUrl: null,
        text: mismatchText(lost),
        href: `/p/${project.key}`,
      });
    }
    // Late receipts belong to the customer, not to each project: one line per customer, and only
    // projects that have started count (a project created today is not behind on anything).
    const started = !project.startDate || project.startDate < todayIsoUtc();
    if ((c360.wms?.lateReceipts ?? 0) > 0 && openTasks > 0 && started) {
      const entry = lateByCustomer.get(key) ?? {
        late: c360.wms?.lateReceipts ?? 0,
        name,
        receiptsUrl: c360.wms?.receiptsUrl ?? null,
        projects: [],
      };
      entry.projects.push({ key: project.key, openTasks });
      lateByCustomer.set(key, entry);
    }
  }
  for (const [key, entry] of lateByCustomer) {
    const open = entry.projects.reduce((sum, p) => sum + p.openTasks, 0);
    const keys = entry.projects.map((p) => p.key);
    const who =
      keys.length === 1
        ? `${keys[0]} has`
        : `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]} have`;
    const late = {
      customer: entry.name,
      fact: `${plural(entry.late, 'receipt is', 'receipts are')} late`,
      task: null,
      work: `${who} ${plural(open, 'open task', 'open tasks')}`,
    };
    mismatches.push({
      id: `late:${key}`,
      kind: 'receipts-late',
      tone: 'warning',
      ...late,
      projectHref: `/p/${entry.projects[0]?.key ?? ''}`,
      dealUrl: null,
      receiptsUrl: entry.receiptsUrl,
      text: mismatchText(late),
      href: `/p/${entry.projects[0]?.key ?? ''}`,
    });
  }

  // Task-level: open tasks linked directly to a CRM deal that is already won or lost ("Send revised
  // pricing" still open on a Closed won deal). A won deal only flags work that was meant to happen
  // before the close (see `closedDealTaskNeedsReview`); later follow-ups such as "Phase 3 expansion
  // proposal" are real work, so they are left alone. Phrased as a question with Mark done / Keep / Snooze.
  if (available.crm) {
    const visible = projects.map((project) => project.id);
    const result = await db.execute<{
      task_id: string;
      number: number;
      title: string;
      key: string;
      deal_id: string;
      due_date: string | null;
      created_day: string;
    }>(sql`
      select t.id as task_id, t.number, t.title, p.key, l.target_id as deal_id, t.due_date::text as due_date, t.created_at::date::text as created_day
      from pm.integration_links l
      join pm.tasks t on t.id = l.task_id and t.deleted_at is null
      join pm.statuses s on s.id = t.status_id
      join pm.projects p on p.id = t.project_id
      where l.org_id = ${ctx.orgId} and l.target_type = 'crm_item' and l.task_id is not null
        and s.category not in ('done', 'cancelled')
        and t.project_id = any(${sql.param(visible)}::uuid[])
      limit 200`);
    const dealIds = result.rows.map((row) => row.deal_id);
    const [deals, accounts, closeDates, facts] = await Promise.all([
      getCrmItems(ctx, dealIds, 'read'),
      dealAccountNames(ctx, dealIds),
      dealCloseDates(ctx, dealIds),
      dealFacts(ctx, dealIds),
    ]);
    const today = todayIsoUtc();
    for (const row of result.rows) {
      const deal = deals.get(row.deal_id);
      const stage = `${deal?.status ?? ''}`.toLowerCase();
      const lost = isLostStage({ name: stage });
      const won = !lost && /\bwon\b/.test(stage);
      if (!deal || (!won && !lost)) continue;
      if (
        !closedDealTaskNeedsReview({
          outcome: won ? 'won' : 'lost',
          closeDate: closeDates.get(row.deal_id) ?? null,
          dueDate: row.due_date,
          createdDay: row.created_day,
        })
      )
        continue;
      const customer = accounts.get(row.deal_id) ?? null;
      const ref = `${row.key}-${row.number}`;
      const parts = {
        customer,
        fact: `Deal ${dealTitleWithoutCustomer(deal.name, customer)} is ${deal.status ?? (won ? 'Won' : 'Lost')}`,
        task: { id: row.task_id, ref, title: undash(row.title), href: `/p/${row.key}/${row.number}` },
        work: `${row.key} task`,
      };
      mismatches.push({
        id: `task:${row.task_id}`,
        kind: 'deal-closed-task-open',
        tone: lost ? 'danger' : 'warning',
        ...parts,
        projectHref: `/p/${row.key}`,
        dealUrl: deal.url,
        receiptsUrl: null,
        text: mismatchText(parts),
        href: `/p/${row.key}/${row.number}`,
      });

      // Every mismatch customer gets a row below, even when the task lives in a project that is not
      // linked to that customer (a "Q4 enterprise deals" pipeline project). Without it the strip
      // named Pinnacle Aerospace and the rows under it had no Pinnacle at all.
      if (
        customer &&
        ![...byCustomer.values()].some((existing) => sameName(existing.customerName, customer))
      ) {
        const fact = facts.get(row.deal_id);
        const project = projects.find((candidate) => candidate.key === row.key);
        const accountKey = fact?.accountId ?? `deal:${row.deal_id}`;
        const linkedOpen = result.rows.filter(
          (other) => other.key === row.key && sameName(accounts.get(other.deal_id) ?? '', customer),
        );
        byCustomer.set(accountKey, {
          key: accountKey,
          customerName: customer,
          customerUrl:
            fact?.accountId && fact.accountBoardId
              ? crmItemUrl(ctx.orgSlug, fact.accountBoardId, fact.accountId)
              : null,
          projects: project
            ? [
                {
                  id: project.id,
                  key: project.key,
                  name: project.name,
                  openTasks: linkedOpen.length,
                  overdue: linkedOpen.filter((other) => other.due_date !== null && other.due_date < today)
                    .length,
                },
              ]
            : [],
          deal: {
            name: dealTitleWithoutCustomer(deal.name, customer),
            stage: deal.status,
            outcome: won ? 'won' : 'lost',
            closeDate: closeDates.get(row.deal_id) ?? null,
            amount: fact?.amount ?? null,
            currency: fact?.currency ?? null,
            url: deal.url,
          },
          lateReceipts: 0,
          exceptions: 0,
          openOrders: 0,
          receiptsUrl: null,
          exceptionsUrl: null,
          risks: [],
          programs: [],
        });
      }
    }
  }

  // Programs join the row of their customer (by id, else by name); a customer with programs only gets its own row.
  for (const program of programs) {
    const customer = program.customer;
    if (!customer) continue;
    const existing =
      byCustomer.get(customer.id) ??
      // Clients whose name is hidden all read the same, so only their id tells them apart (F-195).
      (customer.name === CRM_RECORD_NAME
        ? undefined
        : [...byCustomer.values()].find((row) => sameName(row.customerName, customer.name)));
    const entry = toCustomerProgram(program);
    if (existing) {
      if (!existing.programs.some((p) => p.id === entry.id))
        existing.programs = [...existing.programs, entry];
      continue;
    }
    byCustomer.set(customer.id, {
      key: customer.id,
      customerName: undash(customer.name),
      customerUrl: null,
      projects: [],
      deal: null,
      lateReceipts: 0,
      exceptions: 0,
      openOrders: 0,
      receiptsUrl: null,
      exceptionsUrl: null,
      risks: [],
      programs: [entry],
    });
  }

  const rows = [...byCustomer.values()].sort(
    (a, b) =>
      b.risks.length + b.lateReceipts + b.exceptions - (a.risks.length + a.lateReceipts + a.exceptions) ||
      a.customerName.localeCompare(b.customerName),
  );
  return { available, sources, rows, mismatches: mismatches.slice(0, 6) };
}

/** Live programs the viewer can see (fails soft to none). */
async function livePrograms(ctx: DomainContext): Promise<ProgramListItemDTO[]> {
  try {
    const { listPrograms } = await import('@/server/domain/programs');
    return (await listPrograms(ctx)).filter(
      (program) => program.status !== 'completed' && program.status !== 'archived',
    );
  } catch (error) {
    console.error('[projects] customer pulse programs read failed', error);
    return [];
  }
}

/** The CRM board rule for the reader (AZ-03, F-137), for an item's `board_id` column. */
async function onVisibleBoard(ctx: DomainContext, boardId: SQL): Promise<SQL> {
  const visible = await crmItemsVisible(ctx);
  return sql`${boardId} in (select b.id from ${crmRead.boards(ctx.orgId)} b where ${visible})`;
}

/** Deal id to its close date (YYYY-MM-DD) from the deal's Close date column. */
async function dealCloseDates(ctx: DomainContext, dealIds: readonly string[]): Promise<Map<string, string>> {
  const valid = dealIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (valid.length === 0) return new Map();
  try {
    const result = await db.execute<{ id: string; close_date: string | null }>(sql`
      select d.id, d.values #>> '{close_date,date}' as close_date
      from ${crmRead.items(ctx.orgId)} d
      where d.org_id = ${ctx.orgId} and d.id = any(${sql.param(valid)}::uuid[]) and d.deleted_at is null
        and ${await onVisibleBoard(ctx, sql`d.board_id`)}`);
    return new Map(
      result.rows
        .filter((row) => row.close_date && /^\d{4}-\d{2}-\d{2}$/.test(row.close_date))
        .map((row) => [row.id, row.close_date as string]),
    );
  } catch {
    return new Map();
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Deal id to its value and its account (id and board, for the account link). */
async function dealFacts(
  ctx: DomainContext,
  dealIds: readonly string[],
): Promise<
  Map<
    string,
    {
      amount: number | null;
      currency: string | null;
      accountId: string | null;
      accountBoardId: string | null;
    }
  >
> {
  const valid = dealIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (valid.length === 0) return new Map();
  try {
    const result = await db.execute<{
      id: string;
      amount: string | null;
      currency: string | null;
      account_id: string | null;
      account_board_id: string | null;
    }>(sql`
      select d.id, d.values #>> '{deal_value,amount}' as amount, d.values #>> '{deal_value,currency}' as currency,
             a.id as account_id, a.board_id as account_board_id
      from ${crmRead.items(ctx.orgId)} d
      left join ${crmRead.items(ctx.orgId)} a on a.id::text = ${singleAccountId(sql`d.values`)} and a.org_id = d.org_id and a.deleted_at is null and a.archived_at is null
        and ${await onVisibleBoard(ctx, sql`a.board_id`)}
      where d.org_id = ${ctx.orgId} and d.id = any(${sql.param(valid)}::uuid[]) and d.deleted_at is null
        and ${await onVisibleBoard(ctx, sql`d.board_id`)}`);
    return new Map(
      result.rows.map((row) => {
        const amount = row.amount !== null && row.amount !== '' ? Number(row.amount) : null;
        return [
          row.id,
          {
            amount: amount !== null && Number.isFinite(amount) ? amount : null,
            currency: row.currency,
            accountId: row.account_id,
            accountBoardId: row.account_board_id,
          },
        ];
      }),
    );
  } catch {
    return new Map();
  }
}

/** True when the org has at least one live CRM deal (an entitled but empty CRM promises nothing). */
async function orgHasDeals(ctx: DomainContext): Promise<boolean> {
  try {
    const result = await db.execute<{ found: boolean }>(sql`
      select exists(
        select 1 from ${crmRead.items(ctx.orgId)} i join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id
        where i.org_id = ${ctx.orgId} and b.kind::text = 'deals' and i.deleted_at is null and b.deleted_at is null
      ) as found`);
    return Boolean(result.rows[0]?.found);
  } catch {
    return false;
  }
}

/** Deal id to its account name ("Frontier Aerospace"), from the deal's Account relation. */
async function dealAccountNames(
  ctx: DomainContext,
  dealIds: readonly string[],
): Promise<Map<string, string>> {
  const valid = dealIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (valid.length === 0) return new Map();
  try {
    const result = await db.execute<{ id: string; name: string }>(sql`
      select d.id, a.name
      from ${crmRead.items(ctx.orgId)} d
      join ${crmRead.items(ctx.orgId)} a on a.id::text = ${singleAccountId(sql`d.values`)} and a.org_id = d.org_id and a.deleted_at is null and a.archived_at is null
        and ${await onVisibleBoard(ctx, sql`a.board_id`)}
      where d.org_id = ${ctx.orgId} and d.id = any(${sql.param(valid)}::uuid[])
        and ${await onVisibleBoard(ctx, sql`d.board_id`)}`);
    return new Map(result.rows.map((row) => [row.id, undash(row.name)]));
  } catch {
    return new Map();
  }
}

/** Today as YYYY-MM-DD (server clock). */
function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
