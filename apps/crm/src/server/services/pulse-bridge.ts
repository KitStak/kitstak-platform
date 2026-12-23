/**
 * KitStak Pulse inside the CRM (item panel "Profit" tab). On a deal: the Pulse jobs made from
 * it, with revenue, cost, profit and margin. On an account: the client's profit and open jobs.
 * Plus the deep links that create a Pulse job from the deal, prefilled.
 *
 * Everything is read through @kitstak/pulse-bridge over the CRM's own executor (one shared
 * Postgres, no browser call to Pulse). Degrades to `available: false` when Pulse is locked for
 * the org, the pulse schema is not installed, or this person has no Pulse role. Money is hidden
 * on the server for people who may not see it in Pulse.
 *
 * Sibling rule (CR-4, F-127): a view only Pulse still shows its jobs and profit here, read only
 * (`readOnly`: no new job, link or log actions). Linking a job and the stage event write into
 * Pulse, so they need full access.
 */
import { handoffOrigin } from './handoff-origin';
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  emitBridgeEvent,
  getClientProfit,
  getClientRecords,
  getJobsForRecord,
  lastDays,
  pulseAvailability,
  pulseUrls,
  rowsOf,
  type BridgeExecutor,
  type PulseJobSummary,
  type PulseJobTotals,
  type PulseMonthPoint,
  type PulsePeriodProfit,
} from '@kitstak/pulse-bridge';
import { dealFacts as sharedDealFacts, type Executor as DealFactsExecutor } from '@kitstak/db/crm-deal-facts';
import { customerLinks } from '@kitstak/db/schema';
import { linkRecords, RecordLinkError, type Executor as LinksExecutor } from '@kitstak/db/record-links';
import { fromScaled } from '@kitstak/programs-engine/money';
import { env } from '@/server/env';
import { orgSiblingLevel } from '@/server/entitlements';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/http/errors';
import { linkableDealJobs } from '@/lib/pulse-links';

import { requireItem } from './access';
import type { ServiceContext } from './context';
import { hiddenAccounts, hiddenAmong } from './programs-bridge';

export type ItemPulseReason = 'not_licensed' | 'not_installed' | 'no_access' | 'not_applicable';

export interface ItemPulseJob extends PulseJobSummary {
  /** Absolute link to the job in Pulse. */
  readonly url: string;
  /** Absolute link to the daily log, on this job. */
  readonly logUrl: string;
}

export interface ItemPulseDeal {
  /** Deal value in whole cents, when the deal has one. */
  readonly valueCents: number | null;
  readonly currency: string;
  /** The deal's stage is marked done on its board (the CRM rule for won). */
  readonly won: boolean;
  readonly accountName: string | null;
}

export interface ItemPulseClient {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly targetMarginBp: number | null;
  /** The last 90 days. */
  readonly recent: PulsePeriodProfit;
  /** The last 12 months. */
  readonly year: PulsePeriodProfit | null;
  readonly trend: readonly PulseMonthPoint[];
  readonly openJobs: number;
  readonly atRisk: number;
  readonly losing: number;
}

export interface ItemPulseDto {
  readonly available: boolean;
  readonly reason: ItemPulseReason | null;
  readonly kind: 'deal' | 'account' | null;
  readonly pulseUrl: string;
  readonly moneyHidden: boolean;
  /** Pulse is view only: jobs and profit show, with no new job, link or log actions (CR-4). */
  readonly readOnly: boolean;
  /** This person may create and change jobs in Pulse. */
  readonly canManageJobs: boolean;
  /** This person may type work into the Pulse daily log. */
  readonly canLog: boolean;
  readonly deal: ItemPulseDeal | null;
  /** `null` on an account that Pulse has no client for yet. */
  readonly client: ItemPulseClient | null;
  readonly jobs: readonly ItemPulseJob[];
  readonly totals: PulseJobTotals | null;
  /** "Create Pulse job" deep link, prefilled from this record. */
  readonly createJobUrl: string | null;
  /**
   * On a deal, for people who may manage jobs: the open Pulse jobs of the deal's client that are
   * not linked to it yet, so a job that already exists is linked instead of made twice (F-11).
   */
  readonly linkableJobs: readonly ItemPulseJob[];
}

function pulseBase(): string {
  return handoffOrigin('pulse', env.NEXT_PUBLIC_PULSE_URL.replace(/\/+$/, ''));
}

const bridgeDb = (ctx: ServiceContext) => ctx.db as unknown as BridgeExecutor;

function unavailable(reason: ItemPulseReason): ItemPulseDto {
  return {
    available: false,
    reason,
    kind: null,
    pulseUrl: pulseBase(),
    moneyHidden: true,
    readOnly: false,
    canManageJobs: false,
    canLog: false,
    deal: null,
    client: null,
    jobs: [],
    totals: null,
    createJobUrl: null,
    linkableJobs: [],
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface DealFacts {
  readonly valueCents: number | null;
  /** Whole currency units as CRM stores them, for the prefill link. */
  readonly valueUnits: string | null;
  readonly currency: string;
  readonly won: boolean;
  readonly accountItemId: string | null;
  readonly accountName: string | null;
  readonly coreCustomerId: string | null;
}

/**
 * Value, stage and account of a deal through the shared deal facts reader
 * (`@kitstak/db/crm-deal-facts`, docs/programs/SPEC.md 6.2), the same read Projects uses to
 * prefill a program, with the shared won rule (A12).
 */
async function dealFacts(ctx: ServiceContext, itemId: string): Promise<DealFacts> {
  const facts = await sharedDealFacts(ctx.db as unknown as DealFactsExecutor, ctx.orgId, itemId).catch(
    () => null,
  );
  const cents = facts?.valueCents ?? null;
  const asNumber = cents === null ? null : Number(cents);
  // Whole currency units as CRM stores them ("386400", "386400.5"), for the Pulse prefill link.
  const valueUnits = cents === null ? null : fromScaled(cents, 2).replace(/\.?0+$/, '');
  return {
    valueCents: asNumber !== null && Number.isSafeInteger(asNumber) ? asNumber : null,
    valueUnits,
    currency: facts?.currency || 'USD',
    won: facts?.won === true,
    accountItemId: facts?.accountItemId && UUID.test(facts.accountItemId) ? facts.accountItemId : null,
    accountName: facts?.accountName ?? null,
    coreCustomerId: facts?.coreCustomerId ?? null,
  };
}

async function accountCustomerId(ctx: ServiceContext, itemId: string): Promise<string | null> {
  const rows = rowsOf<{ id: string }>(
    await ctx.db.execute(
      sql`select cl.core_customer_id::text as id from crm.customer_links cl where cl.item_id = ${itemId} and cl.org_id = ${ctx.orgId} limit 1`,
    ),
  );
  return rows[0]?.id ?? null;
}

/** Pulse profit for one CRM record. Deals and accounts only; other boards have no Profit tab. */
export async function getItemPulse(ctx: ServiceContext, itemId: string): Promise<ItemPulseDto> {
  const { item, board } = await requireItem(ctx, itemId, 'read');
  if (board.kind !== 'deals' && board.kind !== 'accounts') return unavailable('not_applicable');
  if (item.parentItemId !== null) return unavailable('not_applicable');
  // Jobs and profit are a read: a view only Pulse still shows them, read only (CR-4, F-127).
  const level = await orgSiblingLevel(ctx.orgId, ...integration('crm.pulse.profit', 'read'));
  if (level === 'off') return unavailable('not_licensed');
  const readOnly = level === 'read_only';
  if (!ctx.userId) return unavailable('no_access');
  if (!(await pulseAvailability(bridgeDb(ctx))).installed) return unavailable('not_installed');
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const urls = pulseUrls(pulseBase());
  const withUrls = (job: PulseJobSummary): ItemPulseJob => ({
    ...job,
    url: urls.path(job.path),
    logUrl: urls.log(job.number),
  });

  if (board.kind === 'deals') {
    const [result, facts] = await Promise.all([
      getJobsForRecord(bridgeDb(ctx), who, { type: 'crm_deal', id: item.id }),
      dealFacts(ctx, item.id),
    ]);
    if (!result.available) return unavailable(result.reason);
    const canManageJobs = !readOnly && result.access.canManageJobs;
    const linkable = canManageJobs
      ? linkableDealJobs(await clientJobsOfDeal(ctx, who, facts), result.jobs)
      : [];
    // An account is named only to people who can open it, here and as the client of a job (F-202).
    const named = (await hiddenAccounts(ctx, item.values)).length === 0;
    const clientNamed = await namedClients(ctx, [...result.jobs, ...linkable], named);
    const forReader = (job: PulseJobSummary) =>
      withUrls(job.clientId && clientNamed.get(job.clientId) ? job : { ...job, clientName: null });
    return {
      available: true,
      reason: null,
      kind: 'deal',
      pulseUrl: pulseBase(),
      moneyHidden: result.moneyHidden,
      readOnly,
      canManageJobs,
      canLog: !readOnly && result.access.canLog,
      deal: {
        valueCents: facts.valueCents,
        currency: facts.currency,
        won: facts.won,
        accountName: named ? facts.accountName : null,
      },
      client: null,
      jobs: result.jobs.map(forReader),
      totals: result.totals,
      createJobUrl: canManageJobs
        ? urls.newJobFromDeal({
            dealId: item.id,
            name: item.name,
            value: facts.valueUnits,
            accountItemId: facts.accountItemId,
            coreCustomerId: facts.coreCustomerId,
          })
        : null,
      linkableJobs: linkable.map(forReader),
    };
  }

  const coreCustomerId = await accountCustomerId(ctx, item.id);
  const recent = lastDays(90);
  const result = await getClientProfit(
    bridgeDb(ctx),
    who,
    { crmAccountItemId: item.id, coreCustomerId },
    { from: recent.from, to: recent.to, longDays: 365, trendMonths: 12, jobLimit: 8 },
  );
  if (!result.available) return unavailable(result.reason);
  const canManageJobs = !readOnly && result.access.canManageJobs;
  return {
    available: true,
    reason: null,
    kind: 'account',
    pulseUrl: pulseBase(),
    moneyHidden: result.moneyHidden,
    readOnly,
    canManageJobs,
    canLog: !readOnly && result.access.canLog,
    deal: null,
    client: result.client
      ? {
          id: result.client.id,
          name: result.client.name,
          url: urls.path(result.client.path),
          targetMarginBp: result.client.targetMarginBp,
          recent: result.period,
          year: result.longPeriod,
          trend: result.trend,
          openJobs: result.openJobs,
          atRisk: result.atRisk,
          losing: result.losing,
        }
      : null,
    jobs: result.jobs.map(withUrls),
    totals: null,
    createJobUrl: canManageJobs
      ? `${pulseBase()}/jobs/new?${new URLSearchParams({ crmAccountItemId: item.id, ...(coreCustomerId ? { coreCustomerId } : {}) }).toString()}`
      : null,
    linkableJobs: [],
  };
}

/**
 * For each client of these jobs, whether this person may see its name: they can open every CRM account
 * the client stands for, its own and those of its shared customer. A client with no account follows
 * the accounts of the deal (`dealNamed`).
 */
async function namedClients(
  ctx: ServiceContext,
  jobs: readonly PulseJobSummary[],
  dealNamed: boolean,
): Promise<ReadonlyMap<string, boolean>> {
  const clients = await getClientRecords(
    bridgeDb(ctx),
    ctx.orgId,
    jobs.flatMap((job) => (job.clientId ? [job.clientId] : [])),
  );
  if (clients.length === 0) return new Map();
  const customers = clients.flatMap((client) => (client.coreCustomerId ? [client.coreCustomerId] : []));
  const links = customers.length
    ? await ctx.db
        .select({ customerId: customerLinks.coreCustomerId, itemId: customerLinks.itemId })
        .from(customerLinks)
        .where(and(eq(customerLinks.orgId, ctx.orgId), inArray(customerLinks.coreCustomerId, customers)))
    : [];
  const accountsOf = new Map(
    clients.map((client) => [
      client.id,
      [
        ...(client.crmAccountItemId ? [client.crmAccountItemId] : []),
        ...links.filter((link) => link.customerId === client.coreCustomerId).map((link) => link.itemId),
      ],
    ]),
  );
  const hidden = new Set(await hiddenAmong(ctx, [...accountsOf.values()].flat()));
  return new Map(
    [...accountsOf].map(([id, accounts]) => [
      id,
      accounts.length === 0 ? dealNamed : !accounts.some((account) => hidden.has(account)),
    ]),
  );
}

/** The Pulse jobs of a deal's client: by the CRM account, else by the shared customer. */
async function clientJobsOfDeal(
  ctx: ServiceContext,
  who: { orgId: string; userId: string },
  facts: DealFacts,
): Promise<PulseJobSummary[]> {
  const reads = [
    facts.accountItemId
      ? getJobsForRecord(bridgeDb(ctx), who, { type: 'crm_account', id: facts.accountItemId }, { limit: 50 })
      : null,
    facts.coreCustomerId
      ? getJobsForRecord(
          bridgeDb(ctx),
          who,
          { type: 'core_customer', id: facts.coreCustomerId },
          { limit: 50 },
        )
      : null,
  ].filter((read): read is NonNullable<typeof read> => read !== null);
  const results = await Promise.all(reads);
  return results.flatMap((result) => (result.available ? [...result.jobs] : []));
}

/**
 * Links a Pulse job that already exists to a deal (F-11): one `related` edge in
 * `core.record_links`, which the Profit tab and the deal chip read like a job made from the deal.
 * Only an open job of the deal's client, and only for people who may manage Pulse jobs.
 */
export async function linkDealPulseJob(
  ctx: ServiceContext,
  itemId: string,
  jobId: string,
): Promise<{ linkId: string; jobNumber: string }> {
  const { item, board } = await requireItem(ctx, itemId, 'write');
  if (board.kind !== 'deals' || item.parentItemId !== null)
    throw new NotFoundError('Deal', 'Only a deal can be linked to a Pulse job.');
  // A link writes into Pulse's records: full access only (CR-4, F-127).
  const level = await orgSiblingLevel(ctx.orgId, ...integration('crm.pulse.profit', 'write'));
  if (level !== 'full' || !ctx.userId) {
    const viewOnly =
      (await orgSiblingLevel(ctx.orgId, ...integration('crm.pulse.profit', 'read'))) === 'read_only';
    throw new ForbiddenError(
      viewOnly
        ? 'KitStak Pulse is view only for this workspace, so jobs can’t be linked from here.'
        : 'Pulse is not part of this workspace.',
    );
  }
  const who = { orgId: ctx.orgId, userId: ctx.userId };
  const [result, facts] = await Promise.all([
    getJobsForRecord(bridgeDb(ctx), who, { type: 'crm_deal', id: item.id }),
    dealFacts(ctx, item.id),
  ]);
  if (!result.available) throw new ForbiddenError('Pulse jobs cannot be read right now.');
  if (!result.access.canManageJobs)
    throw new ForbiddenError('Your Pulse role cannot link jobs. Ask a manager to link it.');
  if (result.jobs.some((job) => job.id === jobId))
    throw new ConflictError('That job is already linked to this deal.');
  const job = linkableDealJobs(await clientJobsOfDeal(ctx, who, facts), result.jobs).find(
    (candidate) => candidate.id === jobId,
  );
  if (!job) throw new NotFoundError('Job', "Pick an open Pulse job of this deal's client.");
  try {
    const link = await linkRecords(ctx.db as unknown as LinksExecutor, {
      orgId: ctx.orgId,
      from: { type: 'crm_deal', id: item.id },
      to: { type: 'pulse_job', id: job.id },
      relation: 'related',
      cache: { title: `${job.number} ${job.name}`, status: job.statusLabel, url: job.path },
      meta: { linkedFrom: 'crm' },
      createdBy: ctx.userId,
    });
    return { linkId: link.id, jobNumber: job.number };
  } catch (error) {
    if (error instanceof RecordLinkError) throw new ConflictError(error.message);
    throw error;
  }
}

/**
 * Tells Pulse a deal's stage changed, so "won deals with no job yet" and linked jobs refresh on
 * its next page load. It does nothing when Pulse is absent. The
 * event is a write into Pulse, so it is sent only while Pulse has full access (CR-4, F-127).
 */
export async function notifyPulseOfStageChange(
  ctx: ServiceContext,
  itemId: string,
  stageLabelId: string | null,
): Promise<void> {
  if ((await orgSiblingLevel(ctx.orgId, ...integration('crm.pulse.profit', 'write'))) !== 'full') return;
  await emitBridgeEvent(
    bridgeDb(ctx),
    { orgId: ctx.orgId },
    { kind: 'crm_deal_stage_changed', targetId: itemId, payload: { stage: stageLabelId } },
  );
}
