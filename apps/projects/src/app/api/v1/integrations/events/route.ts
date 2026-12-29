import { restrictedLogin, runForOrg, scopedMail, pendingWorkspaces } from '@kitstak/db/request-pool';
import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import { orgsWithScheduledAutomations, sweepAutomations } from '@/server/domain/automation-sweep';
import { env } from '@/server/env';
import { failureReason } from '@/server/integrations/failure-reason';
import { drainIntegrationEvents, orgsWithPendingEvents } from '@/server/integrations/events';
import { orgsWithRecordTriggers } from '@/server/integrations/record-triggers';
import { runProgramSweep } from '@/server/domain/programs';
import { deliverNotificationEmails } from '@/server/domain/notification-emails';
import { EVENT_WAKE_HEADER, verifyEventWake } from '@kitstak/pm-bridge/wake';

/**
 * The scheduler's heartbeat (Vercel Cron, every 5 minutes, with CRON_SECRET set):
 *   1. drains CRM/WMS events (pm.integration_events) for every org that has some, and
 *   2. runs scheduled automations ("due soon", "overdue", CRM stage, WMS shipped) and cross-app
 *      recipes (deal won, receipt discrepancy, count variance) for every org with such a rule, then
 *   3. emails each active member their new notifications (server/domain/notification-emails.ts),
 * so automations fire even when nobody has Projects open. Signed-in use also does both lazily.
 * The event drain, scheduled automations, the program sweep and the emails run only for orgs where
 * Projects is at full access (LC-2); the gate lives in each job, so a page load cannot get around
 * it. One org failing never stops the rest.
 */
function authorized(request: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get('authorization') ?? '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Acts for the org as its first active owner, or another active member when no owner is left
 * (automation runs are attributed to "KitStak").
 */
async function orgContext(orgId: string): Promise<DomainContext | null> {
  const result = await db.execute<{ slug: string; user_id: string | null }>(sql`
    select o.slug, (select m.user_id from core.member m
      where m.organization_id = o.id
        and m.role !~* '(^|,)[[:space:]]*deactivated:'
      order by (m.role ~ '(^|,)[[:space:]]*owner[[:space:]]*(,|$)') desc, m.created_at, m.id limit 1) as user_id
    from core.organization o where o.id = ${orgId}`);
  const org = result.rows[0];
  if (!org?.user_id) return null;
  return {
    orgId,
    orgSlug: org.slug,
    userId: org.user_id,
    userName: 'KitStak',
    orgRole: 'owner',
    actorKind: 'integration',
  };
}

/** Orgs with at least one live program. */
async function orgsWithPrograms(): Promise<string[]> {
  try {
    const result = await db.execute<{ org_id: string }>(
      sql`select distinct org_id::text as org_id from pm.projects where kind = 'program' and deleted_at is null limit 500`,
    );
    return result.rows.map((row) => row.org_id);
  } catch {
    return [];
  }
}

async function due(job: 'mail' | 'events' | 'rules' | 'programs') {
  const result = await db.execute<{ org_id: string }>(pendingWorkspaces(job));
  return result.rows.map((row) => row.org_id);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json(
      { error: { code: 'UNAUTHENTICATED', message: 'This route is for the scheduler.' } },
      { status: 401 },
    );
  }
  const [eventOrgs, ruleOrgs, recipeOrgs, programOrgs] = restrictedLogin(env.DATABASE_URL)
    ? await Promise.all([due('events'), due('rules'), [], due('programs')] as const)
    : await Promise.all([
        orgsWithPendingEvents(),
        orgsWithScheduledAutomations(),
        orgsWithRecordTriggers(),
        orgsWithPrograms(),
      ]);
  const pending = new Set(eventOrgs);
  const programSet = new Set(programOrgs);
  const orgIds = [...new Set([...eventOrgs, ...ruleOrgs, ...recipeOrgs, ...programOrgs])];
  let handled = 0;
  let checked = 0;
  let programsSkipped = 0;
  for (const orgId of orgIds) {
    try {
      await runForOrg(orgId, async () => {
        const ctx = await orgContext(orgId);
        if (!ctx) return;
        if (pending.has(orgId)) handled += await drainIntegrationEvents(ctx, { force: true });
        checked += await sweepAutomations(ctx, { force: true });
        // Programs (docs/programs/SPEC.md 4.9): schedules, due charges and reminders, with nobody signed in.
        if (programSet.has(orgId) && (await runProgramSweep(ctx)).skipped) programsSkipped += 1;
      });
    } catch (error) {
      console.warn('[projects] scheduler run failed for an org', { reason: failureReason(error) });
    }
  }
  // Last, so the reminders made above go out on this run. A mail failure never fails the heartbeat.
  const emails = await scopedMail(env.DATABASE_URL, () => due('mail'), deliverNotificationEmails).catch(
    (error: unknown) => {
      console.warn('[projects] notification emails failed', { reason: failureReason(error) });
      return null;
    },
  );
  return NextResponse.json(
    { data: { orgs: orgIds.length, handled, checked, programsSkipped, emails } },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A wake from the CRM (F-44): it just queued a "Deal won" event for this org, so drain that org's
 * queue now instead of on the next page load or cron run. Signed with the shared app secret
 * (@kitstak/pm-bridge/wake); it only drains events that are already queued.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
  const orgId = typeof body?.orgId === 'string' && UUID.test(body.orgId) ? body.orgId : null;
  if (!orgId || !verifyEventWake(env.BETTER_AUTH_SECRET, orgId, request.headers.get(EVENT_WAKE_HEADER))) {
    return NextResponse.json(
      { error: { code: 'UNAUTHENTICATED', message: 'This route is for KitStak apps.' } },
      { status: 401 },
    );
  }
  return runForOrg(orgId, async () => {
    const ctx = await orgContext(orgId);
    if (!ctx)
      return NextResponse.json({ data: { handled: 0 } }, { headers: { 'Cache-Control': 'no-store' } });
    const handled = await drainIntegrationEvents(ctx, { force: true });
    return NextResponse.json({ data: { handled } }, { headers: { 'Cache-Control': 'no-store' } });
  });
}
