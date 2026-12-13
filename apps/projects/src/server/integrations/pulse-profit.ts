/**
 * KitStak Pulse profit for a project (Overview "Profit" strip): the Pulse jobs linked
 * to this project, with health, progress, revenue, cost, profit and margin.
 *
 * Read through @kitstak/pulse-bridge over this app's own database handle (one shared Postgres,
 * no browser call to Pulse). Fails soft: when the organization is not licensed for Pulse, the
 * pulse schema is not installed, or this person has no Pulse role, the answer is
 * `available: false` and the strip is not shown. Money is hidden on the server for people who
 * may not see it in Pulse.
 */
import { integration } from '@kitstak/capabilities/registry';
import 'server-only';
import {
  emitBridgeEvent,
  getJobsForRecord,
  pulseAvailability,
  pulseUrls,
  resolvePulseAccess,
  type BridgeExecutor,
  type PulseJobSummary,
  type PulseJobTotals,
} from '@kitstak/pulse-bridge';
import { sql } from 'drizzle-orm';
import { searchProgramJobs, type JobPick } from '@kitstak/pulse-bridge/programs';
import { db, type Executor } from '@/server/db';
import { appUrls } from '@/server/env';
import { orgModuleFlags, orgSiblingLevel } from '@/server/entitlements';
import type { DomainContext } from '@/server/domain/_shared';

export interface PulseProfitJob extends PulseJobSummary {
  /** Absolute link to the job in Pulse. */
  readonly url: string;
  readonly logUrl: string;
}

export interface PulseProfit {
  readonly available: boolean;
  readonly reason: 'not_licensed' | 'not_installed' | 'no_access' | null;
  readonly pulseUrl: string;
  readonly moneyHidden: boolean;
  /** True when Pulse is view only: jobs show, with no logging, linking or new jobs (CR-4, F-127). */
  readonly readOnly: boolean;
  readonly canLog: boolean;
  readonly canManageJobs: boolean;
  readonly jobs: readonly PulseProfitJob[];
  readonly totals: PulseJobTotals | null;
  /** "Track profit for this project" deep link. Null when this person cannot add Pulse jobs. */
  readonly createJobUrl: string | null;
  /** The project, so "Link a Pulse job" can link one that already exists (F-66). */
  readonly projectId: string | null;
  /** The project's shared customer: the link picker lists that client's jobs first. */
  readonly customerId: string | null;
}

const bridgeDb = (executor: Executor = db) => executor as unknown as BridgeExecutor;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function off(reason: PulseProfit['reason']): PulseProfit {
  return {
    available: false,
    reason,
    pulseUrl: appUrls().pulse,
    moneyHidden: true,
    readOnly: false,
    canLog: false,
    canManageJobs: false,
    jobs: [],
    totals: null,
    createJobUrl: null,
    projectId: null,
    customerId: null,
  };
}

export async function pulseProfit(
  ctx: DomainContext,
  project: { readonly id: string; readonly name: string; readonly crmCustomerId?: string | null },
): Promise<PulseProfit> {
  try {
    // A view only Pulse still shows its jobs here, read only: no logging or new jobs (CR-4, F-127).
    const level = await orgSiblingLevel(ctx.orgId, ...integration('projects.pulse.profit', 'read'));
    if (level === 'off') return off('not_licensed');
    const readOnly = level === 'read_only';
    if (!(await pulseAvailability(bridgeDb())).installed) return off('not_installed');
    const result = await getJobsForRecord(
      bridgeDb(),
      { orgId: ctx.orgId, userId: ctx.userId },
      { type: 'pm_project', id: project.id },
      { limit: 12 },
    );
    if (!result.available) return off(result.reason);
    const urls = pulseUrls(appUrls().pulse);
    return {
      available: true,
      reason: null,
      pulseUrl: appUrls().pulse,
      moneyHidden: result.moneyHidden,
      readOnly,
      canLog: !readOnly && result.access.canLog,
      canManageJobs: !readOnly && result.access.canManageJobs,
      jobs: result.jobs.map((job) => ({ ...job, url: urls.path(job.path), logUrl: urls.log(job.number) })),
      totals: result.totals,
      createJobUrl:
        !readOnly && result.access.canManageJobs ? urls.newJobFromProject(project.id, project.name) : null,
      projectId: project.id,
      customerId: project.crmCustomerId ?? null,
    };
  } catch {
    return off('not_installed');
  }
}

/**
 * Tells Pulse that time was logged on a project, so a job that counts this project's time as
 * labor hours refreshes on its next page load. Fire and forget: never throws, and does nothing
 * when Pulse is not installed. Safe inside a caller's transaction (it uses a savepoint).
 */
export async function notifyPulseOfTime(executor: Executor, orgId: string, projectId: string): Promise<void> {
  try {
    await emitBridgeEvent(bridgeDb(executor), { orgId }, { kind: 'pm_time_logged', targetId: projectId });
  } catch {
    // Pulse is away: nothing to tell.
  }
}

/**
 * Open Pulse jobs to link to a project, a program or a build (the "Link a Pulse job" picker, F-66).
 * Only for people with a Pulse role in a workspace licensed for Pulse. With `customerId`, the jobs
 * of the Pulse client for that shared customer, when Pulse has one; otherwise every open job.
 */
export async function searchPulseJobs(
  ctx: DomainContext,
  input: {
    readonly q?: string;
    readonly purpose: 'bills_to' | 'related';
    readonly customerId?: string | null;
    readonly target?: { readonly kind: 'program' | 'build'; readonly programId: string | null };
  },
): Promise<{ available: true; jobs: JobPick[] } | { available: false; reason: string }> {
  try {
    const flags = await orgModuleFlags(ctx.orgId);
    if (!flags.pulse) return { available: false, reason: 'not_licensed' };
    const who = { orgId: ctx.orgId, userId: ctx.userId };
    const access = await resolvePulseAccess(bridgeDb(), who);
    if (access.role === 'none') return { available: false, reason: 'no_access' };
    let clientId: string | null = null;
    if (input.customerId && UUID.test(input.customerId)) {
      const rows = (await db.execute(
        sql`select id::text as id from pulse.clients where org_id = ${ctx.orgId}::uuid and core_customer_id = ${input.customerId}::uuid order by created_at limit 1`,
      )) as unknown as { rows: { id: string }[] };
      clientId = rows.rows[0]?.id ?? null;
    }
    return await searchProgramJobs(bridgeDb(), who, {
      q: input.q,
      purpose: input.purpose,
      clientId,
      target: input.target,
    });
  } catch {
    return { available: false, reason: 'not_installed' };
  }
}
