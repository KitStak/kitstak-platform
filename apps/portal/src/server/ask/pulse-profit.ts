/**
 * The first question the box answers: profit and margin for one customer, or the whole company,
 * over a period. Every number comes from Pulse's own profit table (`pulse.fact_days`) with the kinds
 * Pulse itself sums, so the answer matches the Profit page to the cent.
 *
 * Access is Pulse's own rule, read fresh for every question: only a person who sees money and has
 * the Profit page gets a number. Every statement names the organization from the session.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import {
  getClientProfit,
  getOrgSummary,
  pulseUrls,
  resolvePulseAccess,
  type BridgeExecutor,
  type PulseUrls,
} from '@kitstak/pulse-bridge';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';
import type { ParsedQuestion } from '@/lib/ask/parse';
import type { Period } from '@/lib/ask/period';
import { pickByName, type NamedRow } from '@/lib/ask/resolve';
import { profitSentence } from '@/lib/ask/sentence';
import type { AskEvidenceRow, AskOutcome, AskSubject } from '@/lib/ask/types';
import { bestFirst, label, matchesQuery, subtitleOf, text } from '@/server/search/context';

export interface AskContext {
  /** The time limited, read only transaction the answer runs in (src/server/search/db.ts). */
  readonly db: KitstakPgExecutor;
  readonly orgId: string;
  readonly userId: string;
  /** Origin of Pulse, without a trailing slash. */
  readonly pulseUrl: string;
}

export interface ProfitQuestion {
  readonly parsed: ParsedQuestion;
  /** The customer picked from "Did you mean", when one was. */
  readonly clientId: string | null;
  /** The period picked on the answer, when one was. */
  readonly period: Period | null;
}

/** Lines in the table under the answer. The rest are counted, and still in the totals. */
export const MAX_EVIDENCE_ROWS = 8;
/** Customers offered when a name fits several. */
const MAX_CHOICES = 6;

const NO_MONEY_ACCESS =
  'Your role in Pulse does not include profit numbers. Ask a Pulse admin if you need them.';
const NO_PULSE = 'Profit questions need KitStak Pulse, and it is not set up for you in this organization.';

/** The kinds Pulse counts as revenue and as cost (packages/pulse-bridge/src/read.ts). An approved invoice is neither. */
const REVENUE = sql`coalesce(sum(f.amount_cents) filter (where f.kind in ('revenue_base', 'revenue_vas', 'revenue_other')), 0)::bigint`;
const COST = sql`coalesce(sum(f.amount_cents) filter (where f.kind in ('labor', 'material', 'other', 'shared')), 0)::bigint`;
/** Pulse's own margin rule (packages/pulse-bridge/src/read.ts): basis points, null without revenue. */
const MARGIN = sql`case when t.revenue > 0 and abs(round((t.revenue - t.cost)::numeric * 10000 / t.revenue::numeric)) <= 1000000
                        then round((t.revenue - t.cost)::numeric * 10000 / t.revenue::numeric)::int end`;

interface ClientRow extends NamedRow {
  readonly status: string | null;
}

interface MoneyRow {
  readonly id: string | null;
  readonly title: string | null;
  readonly number: string | null;
  readonly status: string | null;
  readonly revenue: string;
  readonly cost: string;
  readonly margin_bp: number | null;
  readonly total: string;
}

type Row<T> = T & Record<string, unknown>;

/** A bigint column as a number. Money here is far below the limit; past it the answer fails, never rounds. */
function cents(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error('A Pulse amount is not a whole number of cents.');
  return parsed;
}

function profitLink(urls: PulseUrls, period: Period, clientId: string | null): string {
  const params = new URLSearchParams(clientId ? { by: 'job', client: clientId } : { by: 'client' });
  params.set('from', period.from);
  params.set('to', period.to);
  return urls.path(`/profit?${params.toString()}`);
}

async function clientById(ctx: AskContext, clientId: string): Promise<ClientRow | null> {
  const found = await ctx.db.execute<Row<ClientRow>>(sql`
    select c.id::text as id, c.name, c.code, c.status
      from pulse.clients c
     where c.org_id = ${ctx.orgId}::uuid and c.deleted_at is null and c.id = ${clientId}::uuid`);
  return found.rows[0] ?? null;
}

async function clientsNamed(ctx: AskContext, name: string): Promise<readonly ClientRow[]> {
  const found = await ctx.db.execute<Row<ClientRow>>(sql`
    select c.id::text as id, c.name, c.code, c.status
      from pulse.clients c
     where c.org_id = ${ctx.orgId}::uuid and c.deleted_at is null
       and ${matchesQuery(name, [sql`c.name`, sql`c.code`])}
     order by ${bestFirst(name, sql`c.name`)}, (c.status = 'active') desc, c.name
     limit ${MAX_CHOICES}`);
  return found.rows;
}

/** The money of the period, one line per job of a customer or per customer of the company, biggest first. */
async function evidence(
  ctx: AskContext,
  period: Period,
  clientId: string | null,
): Promise<{ rows: readonly MoneyRow[]; total: number }> {
  const key: SQL = clientId ? sql`f.job_id` : sql`f.client_id`;
  const scope: SQL = clientId ? sql`and f.client_id = ${clientId}::uuid` : sql``;
  const named: SQL = clientId
    ? sql`j.name as title, j.number, j.status from t left join pulse.jobs j on j.id = t.id and j.org_id = ${ctx.orgId}::uuid`
    : sql`c.name as title, c.code as number, null::text as status from t left join pulse.clients c on c.id = t.id and c.org_id = ${ctx.orgId}::uuid`;
  const found = await ctx.db.execute<Row<MoneyRow>>(sql`
    with t as (
      select ${key} as id,
             ${REVENUE} as revenue,
             ${COST} as cost
        from pulse.fact_days f
       where f.org_id = ${ctx.orgId}::uuid and f.work_date between ${period.from}::date and ${period.to}::date ${scope}
       group by ${key})
    select t.id::text as id, t.revenue::text as revenue, t.cost::text as cost, ${MARGIN} as margin_bp,
           count(*) over () as total, ${named}
     where t.revenue <> 0 or t.cost <> 0
     order by t.revenue desc, t.cost desc, t.id
     limit ${MAX_EVIDENCE_ROWS}`);
  return { rows: found.rows, total: found.rows.length > 0 ? cents(found.rows[0]!.total) : 0 };
}

function toEvidenceRow(row: MoneyRow, urls: PulseUrls, ofJobs: boolean): AskEvidenceRow {
  const revenueCents = cents(row.revenue);
  const costCents = cents(row.cost);
  const money = { revenueCents, costCents, profitCents: revenueCents - costCents, marginBp: row.margin_bp };
  const number = text(row.number);
  const name = text(row.title);
  if (row.id === null)
    return { id: 'none', title: 'Not tied to a job', subtitle: null, href: null, ...money };
  if (ofJobs) {
    return {
      id: row.id,
      title: [number, name].filter(Boolean).join(' ') || 'Job',
      subtitle: label(row.status),
      href: urls.job(number ?? row.id),
      ...money,
    };
  }
  return {
    id: row.id,
    title: name ?? 'Customer',
    subtitle: subtitleOf(number),
    href: urls.client({ pulseClientId: row.id }),
    ...money,
  };
}

type SubjectOutcome = { readonly subject: AskSubject | null } | { readonly outcome: AskOutcome };

async function findSubject(
  ctx: AskContext,
  question: ProfitQuestion,
  period: Period,
): Promise<SubjectOutcome> {
  const entityText = question.parsed.entityText;
  if (question.clientId !== null) {
    const client = await clientById(ctx, question.clientId);
    return client
      ? { subject: { id: client.id, name: client.name } }
      : { outcome: { ok: true, status: 'not_found', entityText, period } };
  }
  if (entityText === '') return { subject: null };
  const picked = pickByName(await clientsNamed(ctx, entityText), entityText);
  if (picked.kind === 'none') return { outcome: { ok: true, status: 'not_found', entityText, period } };
  if (picked.kind === 'one') return { subject: { id: picked.row.id, name: picked.row.name } };
  const choices = picked.rows.map((row) => ({
    id: row.id,
    name: row.name,
    detail: subtitleOf(row.code, row.status === 'active' ? null : label(row.status)),
  }));
  return { outcome: { ok: true, status: 'ambiguous', entityText, period, choices } };
}

/** The four totals, from the bridge functions Pulse's own tests pin to `pulse.fact_days`. */
async function totals(ctx: AskContext, period: Period, subject: AskSubject | null) {
  const db = ctx.db as unknown as BridgeExecutor;
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  if (subject === null) {
    const summary = await getOrgSummary(db, who, period);
    return summary.available ? summary : null;
  }
  const profit = await getClientProfit(
    db,
    who,
    { pulseClientId: subject.id },
    { from: period.from, to: period.to, jobLimit: 0 },
  );
  return profit.available && profit.client !== null ? profit.period : null;
}

export async function answerPulseProfit(ctx: AskContext, question: ProfitQuestion): Promise<AskOutcome> {
  const access = await resolvePulseAccess(ctx.db as unknown as BridgeExecutor, {
    orgId: ctx.orgId,
    userId: ctx.userId,
  });
  if (access.role === 'none') return { ok: true, status: 'no_access', message: NO_PULSE };
  // The rule of Pulse's own Profit page: sees money, and is not a supervisor.
  if (!access.seesMoney || access.role === 'supervisor')
    return { ok: true, status: 'no_access', message: NO_MONEY_ACCESS };

  const period = question.period ?? question.parsed.period;
  const found = await findSubject(ctx, question, period);
  if ('outcome' in found) return found.outcome;
  const { subject } = found;

  const sum = await totals(ctx, period, subject);
  if (sum === null) return { ok: true, status: 'no_access', message: NO_PULSE };
  if (sum.revenueCents === null || sum.costCents === null || sum.profitCents === null)
    throw new Error('Pulse gave no totals to a person who sees money.');

  const urls = pulseUrls(ctx.pulseUrl);
  const lines = await evidence(ctx, period, subject?.id ?? null);
  const figures = {
    revenueCents: sum.revenueCents,
    costCents: sum.costCents,
    profitCents: sum.profitCents,
    marginBp: sum.marginBp,
  };
  return {
    ok: true,
    status: 'answer',
    answer: {
      intent: 'pulse.profit',
      focus: question.parsed.focus,
      subject,
      period,
      periodNamed: question.period !== null || question.parsed.periodNamed,
      ...figures,
      sentence: profitSentence({ subject: subject?.name ?? null, period, ...figures }),
      rowsOf: subject ? 'jobs' : 'customers',
      rows: lines.rows.map((row) => toEvidenceRow(row, urls, subject !== null)),
      moreRows: Math.max(0, lines.total - lines.rows.length),
      openHref: profitLink(urls, period, subject?.id ?? null),
      openLabel: 'Open in Pulse',
    },
  };
}
