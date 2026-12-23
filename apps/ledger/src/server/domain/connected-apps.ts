/**
 * Settings, Connected apps (docs/ledger/SPEC.md 13, `/settings/apps`): for each sibling app (WMS, Pulse,
 * Projects, CRM, Crew, Portal), whether Ledger can use it in this workspace, what flows between them in
 * plain words, and the last time something came across. Every read fails soft: an app that cannot be
 * read shows as not connected, and Ledger keeps working on its own.
 *
 * "Last" comes from Ledger's own rows (invoice sources, bridge events, bills matched to a purchase
 * order, Pulse accruals, Projects tasks, customers added from CRM). Crew supplies the most recent
 * approval date for temp agency hours that Ledger can currently read.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { parkedDeliveries } from '@kitstak/db/delivery-operations';
import type { SiblingUse } from '@kitstak/entitlements';
import { ledgerRecovery } from '@kitstak/ledger-bridge/recovery';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { orgModuleFlags } from '@/server/entitlements';
import type { DomainContext } from './_shared';
import { requireRight } from './access';
import { crewAvailability, readLastAgencyApprovalDay } from './crew-hours';
import { crmIsReady } from './crm-accounts';
import { projectsAvailable } from './projects-tasks';
import { pulseJobsAvailable } from './pulse-jobs';
import { wmsBillSchema } from './wms-bills';

export type ConnectedAppKey = 'wms' | 'pulse' | 'projects' | 'crm' | 'crew' | 'portal';

/**
 * `on`: Ledger uses it. `view_only`: in the plan but view only (CR-4): what it sent stays readable in
 * Ledger, nothing new comes across. `not_in_plan`: the app is not in this workspace's plan.
 * `not_set_up`: in the plan, but its data is not here yet.
 */
export type ConnectedAppStatus = 'on' | 'view_only' | 'not_in_plan' | 'not_set_up';

export interface ConnectedApp {
  readonly key: ConnectedAppKey;
  readonly name: string;
  readonly status: ConnectedAppStatus;
  /** What flows between the app and Ledger, one plain sentence each. */
  readonly flows: readonly string[];
  /** The day something last came across (ISO date in the workspace's time zone), or null. */
  readonly lastOn: string | null;
  /** What that last thing was, like "a WMS bill became an invoice draft". */
  readonly lastWhat: string | null;
  /** When the app is read live each time instead of copied, the words for that. */
  readonly live: string | null;
  /** What a connected app with nothing sent yet says: ready, and what will show here first. */
  readonly idle: string | null;
}

const FLOWS: Readonly<
  Record<
    ConnectedAppKey,
    { readonly name: string; readonly flows: readonly string[]; readonly live: string | null }
  >
> = {
  wms: {
    name: 'KitStak WMS',
    flows: [
      'An approved warehouse bill sent to Ledger becomes an invoice draft, one line per charge.',
      'When a bill changes in WMS, its draft is redrawn, held while the bill is back in Draft, or removed when the bill is canceled. An invoice already sent is never changed: it is listed here to credit or invoice the difference.',
      'A bill from a supplier can be matched to a warehouse purchase order, and Ledger warns when it asks for more than the warehouse received.',
      'The close checklist checks that every approved warehouse bill is on an invoice.',
    ],
    live: null,
  },
  pulse: {
    name: 'KitStak Pulse',
    flows: [
      'Jobs that are ready to bill become invoice drafts from Invoices, From Pulse.',
      'Expenses and bill lines can be tagged to a Pulse job, so Pulse counts them as job cost.',
      'At month end, Pulse earned but not billed work fills in the accruals, and closing the month in Ledger locks the month in Pulse.',
    ],
    live: null,
  },
  projects: {
    name: 'KitStak Projects',
    flows: [
      'Make a task in Collections or on a close task, and the task opens in Projects with a link back to Ledger.',
      'Program price cards and output become program invoices.',
    ],
    live: null,
  },
  crm: {
    name: 'KitStak CRM',
    flows: [
      'Add from CRM makes a customer from a CRM account, with its billing email and payment terms.',
      'CRM shows each account its balance from Ledger.',
    ],
    live: null,
  },
  crew: {
    name: 'KitStak Crew',
    flows: ['A temp agency bill is checked against the hours Crew approved for that agency and week.'],
    live: 'Read live each time you open a temp agency bill.',
  },
  portal: {
    name: 'KitStak Portal',
    flows: ['The Portal home shows Money owed to you and Bills due, and opens Ledger from its tile.'],
    live: 'Portal reads the totals live each time someone opens it.',
  },
};

const IDLE_WORDS: Readonly<Record<Exclude<ConnectedAppKey, 'portal'>, string>> = {
  wms: 'Ready. No warehouse bill has been sent to Ledger yet.',
  pulse: 'Ready. No Pulse job has been billed yet.',
  projects: 'Ready. No task or program invoice has come from Projects yet.',
  crm: 'Ready. No customer has been added from CRM yet. CRM already shows Ledger balances.',
  crew: 'Ready. Crew has not approved hours for a temp agency yet.',
};

const LAST_WORDS: Readonly<Record<Exclude<ConnectedAppKey, 'portal'>, string>> = {
  wms: 'Last warehouse bill or purchase order match',
  pulse: 'Last Pulse job billed or month end accrual',
  projects: 'Last task made in Projects or program invoice',
  crm: 'Last customer added from CRM',
  crew: 'Last hours approved in Crew',
};

async function safely<T>(where: string, read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    console.error(
      `[ledger] connected apps read failed (${where})`,
      error instanceof Error ? error.message : error,
    );
    return fallback;
  }
}

/** Ledger receipts and the latest live agency approval, in the ledger timezone. */
async function lastDays(
  ctx: DomainContext,
): Promise<Readonly<Record<Exclude<ConnectedAppKey, 'portal'>, string | null>>> {
  const org = sql`${ctx.orgId}::uuid`;
  const result = await db.execute<{
    wms: string | null;
    pulse: string | null;
    projects: string | null;
    crm: string | null;
    timezone: string;
  }>(
    sql`with tz as (select coalesce((select timezone from ledger.settings where org_id = ${org}), 'UTC') as zone)
        select
          (select (greatest(
             (select max(created_at) from ledger.invoice_sources where org_id = ${org} and source_type like 'wms%'),
             (select max(processed_at) from ledger.bridge_events where org_id = ${org} and kind in ('wms_bill_sent', 'wms_bill_changed')),
             (select max(created_at) from ledger.bill_lines where org_id = ${org} and wms_po_line_id is not null)
           ) at time zone (select zone from tz))::date::text) as wms,
          (select (greatest(
             (select max(created_at) from ledger.invoice_sources where org_id = ${org} and source_type like 'pulse%'),
             (select max(created_at) from ledger.accruals where org_id = ${org} and source = 'pulse')
           ) at time zone (select zone from tz))::date::text) as pulse,
          (select (greatest(
             (select max(created_at) from ledger.invoice_sources where org_id = ${org} and source_type like 'program%'),
             (select max(created_at) from ledger.activity where org_id = ${org} and verb in ('collections.task_made', 'close.task_in_projects'))
           ) at time zone (select zone from tz))::date::text) as projects,
          (select (max(created_at) at time zone (select zone from tz))::date::text from ledger.customer_profiles where org_id = ${org} and crm_account_item_id is not null) as crm,
          (select zone from tz) as timezone`,
  );
  const row = result.rows[0];
  return {
    wms: row?.wms ?? null,
    pulse: row?.pulse ?? null,
    projects: row?.projects ?? null,
    crm: row?.crm ?? null,
    crew: await safely(
      'crew approval day',
      () => readLastAgencyApprovalDay(ctx, row?.timezone ?? 'UTC'),
      null,
    ),
  };
}

type SiblingKey = Exclude<ConnectedAppKey, 'portal'>;

/** Can Ledger use the app's data this way here (its access level, then its tables)? */
const USABLE: Readonly<Record<SiblingKey, (ctx: DomainContext, use: SiblingUse) => Promise<boolean>>> = {
  wms: async (ctx, use) => (await wmsBillSchema(ctx, use)) !== null,
  pulse: (ctx, use) => pulseJobsAvailable(ctx, use),
  projects: (ctx, use) => projectsAvailable(ctx, use),
  crm: (ctx, use) => crmIsReady(ctx, use),
  crew: async (ctx, use) => (await crewAvailability(ctx, use)).available,
};

/** `on` at full access, `view_only` when only reading works (CR-4), else false. */
async function usableAs(ctx: DomainContext, key: SiblingKey): Promise<'on' | 'view_only' | false> {
  if (await safely(key, () => USABLE[key](ctx, 'write'), false)) return 'on';
  return (await safely(key, () => USABLE[key](ctx, 'read'), false)) ? 'view_only' : false;
}

/** Updates for Ledger that stopped after their tries (OR-31). Null when the list cannot be read. */
export const parkedForLedger = scoped(async function parkedForLedger(ctx: DomainContext) {
  await requireRight(ctx, 'settings:manage');
  return safely('parked', () => parkedDeliveries(db, ctx.orgId, 'ledger', ledgerRecovery), null);
});

/** Every sibling app, in the order of the spec, with its status, flows and last activity. Never throws. */
export const connectedApps = scoped(async function connectedApps(
  ctx: DomainContext,
): Promise<readonly ConnectedApp[]> {
  const off = { wms: false, pulse: false, projects: false, crm: false, crew: false, ledger: false } as const;
  const [flags, wms, pulse, projects, crm, crew, last] = await Promise.all([
    safely('plan', () => orgModuleFlags(ctx.orgId), { ...off }),
    usableAs(ctx, 'wms'),
    usableAs(ctx, 'pulse'),
    usableAs(ctx, 'projects'),
    usableAs(ctx, 'crm'),
    usableAs(ctx, 'crew'),
    safely('last', () => lastDays(ctx), { wms: null, pulse: null, projects: null, crm: null, crew: null }),
  ]);
  const ready: Readonly<Record<SiblingKey, 'on' | 'view_only' | false>> = {
    wms,
    pulse,
    projects,
    crm,
    crew,
  };
  const status = (key: SiblingKey): ConnectedAppStatus =>
    ready[key] || (flags[key] ? 'not_set_up' : 'not_in_plan');
  const keys: readonly SiblingKey[] = ['wms', 'pulse', 'projects', 'crm', 'crew'];
  const apps: ConnectedApp[] = keys.map((key) => ({
    key,
    name: FLOWS[key].name,
    status: status(key),
    flows: FLOWS[key].flows,
    lastOn: last[key],
    lastWhat: last[key] ? LAST_WORDS[key] : null,
    live: FLOWS[key].live,
    idle: IDLE_WORDS[key],
  }));
  apps.push({
    key: 'portal',
    name: FLOWS.portal.name,
    status: 'on',
    flows: FLOWS.portal.flows,
    lastOn: null,
    lastWhat: null,
    live: FLOWS.portal.live,
    idle: null,
  });
  return apps;
});
