import 'server-only';
import type { workflowContracts } from '@kitstak/contracts';
import {
  disabledFeatures,
  getEntitlementsFresh,
  moduleAccess,
  type EntitlementsDb,
} from '@kitstak/entitlements';
import { deliverWorkflow } from '@kitstak/events';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import type { DomainContext } from './_shared';
import { orgAllows } from './authz';

const routes = {
  'work_order.released.v1': ['wms', 'projects.inventory.availability', 'wms_work_order'],
  'inventory.received.v1': ['wms', 'projects.inventory.availability', 'wms_receipt'],
  'time_entry.approved.v1': ['crew', 'projects.labor.track', null],
  'invoice.paid.v1': ['ledger', 'ledger.projects.programs', 'ledger_invoice'],
} as const;
type Kind = keyof typeof routes;
type Update = ReturnType<(typeof workflowContracts)[Kind]['schema']['parse']>;
const kinds = Object.keys(routes) as Kind[];

export function workflowOrg() {
  return process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test')
    ? process.env.KITSTAK_PROJECTS_EVENTS_PREVIEW_ORG
    : undefined;
}

/** A win may be the first pending work in an otherwise idle organization. */
export function pendingWorkflowOrgs(existing: string[]) {
  const pending = new Set(existing);
  if (process.env.VERCEL_ENV === 'preview' || (!process.env.VERCEL_ENV && process.env.NODE_ENV === 'test')) {
    for (const org of [workflowOrg(), process.env.KITSTAK_DEAL_WON_PREVIEW_ORG]) {
      if (org) pending.add(org);
    }
  }
  return pending;
}

// These are observations at publication time, never an instruction to post
// hours, change stock, mark a project complete or settle a balance.
export function projectObservation(e: Update) {
  switch (e.type) {
    case 'work_order.released.v1':
      return {
        text: `Work order ${e.payload.code} released for ${e.payload.quantity} units`,
        build: e.payload.buildId,
      };
    case 'inventory.received.v1': {
      const mismatch = e.payload.lines.filter((l) => l.expected !== l.received || l.damaged > 0).length;
      return {
        text: `Receipt ${e.payload.receiptId} · ${mismatch} of ${e.payload.lines.length} lines need review`,
        discrepancies: mismatch,
      };
    }
    case 'time_entry.approved.v1': {
      const jobs = new Map<string, bigint>();
      let total = BigInt(0);
      for (const line of e.payload.entries) {
        const units = BigInt(line.regular) + BigInt(line.overtime) + BigInt(line.doubleTime);
        total += units;
        const job = line.jobId ?? 'unassigned';
        jobs.set(job, (jobs.get(job) ?? BigInt(0)) + units);
      }
      const hours = (n: bigint) => String(n / BigInt(100)) + '.' + String(n % BigInt(100)).padStart(2, '0');
      return {
        text: `Week of ${e.payload.weekStart} · ${hours(total)} approved hours · ${hours(jobs.get('unassigned') ?? BigInt(0))} unassigned`,
        jobHundredths: Object.fromEntries([...jobs].map(([id, n]) => [id, n.toString()])),
      };
    }
    case 'invoice.paid.v1':
      return {
        text: `Invoice payment recorded · ${e.payload.sourceRefs.length} source references`,
        paidAt: e.payload.paidAt,
      };
  }
}

async function access(reader: EntitlementsDb, org: string, kind: Kind) {
  const [source, feature] = routes[kind];
  const plans = await getEntitlementsFresh(reader, org);
  for (const level of [moduleAccess(plans.projects), moduleAccess(plans[source])])
    if (level !== 'full') return { allow: false, layer: 'entitlement', code: 'plan.' + level } as const;
  const disabled = await disabledFeatures(reader, org);
  if (['projects.app', 'projects.automations', source + '.app', feature].some((key) => disabled.has(key)))
    return { allow: false, layer: 'configuration', code: 'disabled' } as const;
  return { allow: true } as const;
}

export async function acceptProjectUpdates(ctx: DomainContext) {
  const org = ctx.orgId;
  if (!org || org !== workflowOrg() || ctx.actorKind !== 'integration' || ctx.orgRole !== 'owner') return [];
  const results = [];
  for (const kind of kinds) {
    const target = routes[kind][2];
    results.push(
      await deliverWorkflow(
        db,
        org,
        kind,
        'projects',
        async (tx) => access(tx as unknown as EntitlementsDb, org, kind),
        async (tx, e) => {
          const written =
            (await tx.execute(sql`insert into pm.workflow_updates(org_id,kind,entity_id,event_id,occurred_at,summary)
 values(${org},${kind},${e.entityId},${e.eventId},${e.occurredAt}::timestamptz,${JSON.stringify(projectObservation(e))}::jsonb)
 on conflict(org_id,kind,entity_id) do update set
 event_id=excluded.event_id,occurred_at=excluded.occurred_at,summary=excluded.summary
 where pm.workflow_updates.occurred_at <= excluded.occurred_at returning event_id`)) as { rows: unknown[] };
          const targetId = e.type === 'inventory.received.v1' ? e.payload.purchaseOrderId : e.entityId;
          if (target && written.rows.length)
            await tx.execute(sql`update pm.integration_links set cached_at=null,cached_status=null
 where org_id=${org} and target_type=${target} and target_id=${targetId}
 and (cached_at is null or cached_at<=${e.occurredAt}::timestamptz)`);
        },
      ),
    );
  }
  return results;
}

export async function projectUpdates(ctx: DomainContext) {
  if (
    !ctx.orgId ||
    ctx.orgId !== workflowOrg() ||
    ctx.actorKind !== 'user' ||
    ctx.orgRole !== 'owner' ||
    !orgAllows(ctx, ctx.orgRole, 'automation:manage_global')
  )
    return [];
  const updates: { id: string; kind: Kind; text: string; occurredAt: string }[] = [];
  for (const kind of kinds) {
    if (!(await access(db as unknown as EntitlementsDb, ctx.orgId, kind)).allow) continue;
    const result = await db.execute<{
      id: string;
      text: string;
      at: Date | string;
    }>(sql`select event_id as id,summary->>'text' as text,occurred_at as at from pm.workflow_updates
 where org_id=${ctx.orgId} and kind=${kind} order by occurred_at desc limit 5`);
    for (const row of result.rows)
      updates.push({ id: row.id, kind, text: row.text, occurredAt: new Date(row.at).toISOString() });
  }
  return updates.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}
