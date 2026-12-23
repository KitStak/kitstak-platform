/**
 * What the project panel reads from other apps (UX-09, T-25). Each read applies the owning app's own rule for
 * this person: CRM by board visibility, Pulse through its bridge, which checks the person again.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { SectionContent } from '@kitstak/capabilities/entity-panel';
import { crmRead } from '@kitstak/db/crm-read';
import { resolvePulseAccess, type BridgeExecutor } from '@kitstak/pulse-bridge';
import { formatCents, formatMarginBp } from '@kitstak/pulse-bridge/format';
import type { RoleAssignment } from '@kitstak/permissions';
import { formatMoney } from '@/lib/money';
import { db } from '@/server/db';
import type { DomainContext } from '@/server/domain/_shared';
import { crmItemUrl } from '../crm';
import { tableExists } from '../detect';
import { pulseProfit } from '../pulse-profit';
import { crmItemsVisible } from '../crm-viewer';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The person's right to read profit in Pulse. The bridge answers rights, not roles, so a custom Pulse role counts
 * like a template: one grant with exactly what the bridge allows. A failed read or no access grants nothing.
 */
export async function pulseRoles(who: {
  readonly orgId: string;
  readonly userId: string;
}): Promise<readonly RoleAssignment[]> {
  const access = await resolvePulseAccess(db as unknown as BridgeExecutor, who);
  if (access.canRead === false || !access.seesMoney) return [];
  return [{ app: 'pulse', role: 'pulse.viewer', permissions: ['pulse.workspace.read', 'pulse.money.read'] }];
}

/** The deal or account this project is linked to, when it is on a CRM board this person reaches. */
export async function linkedDeal(ctx: DomainContext, itemId: string | null): Promise<SectionContent | null> {
  if (!itemId || !UUID.test(itemId) || !(await tableExists('crm.items'))) return null;
  // The CRM's own board rule for this person (`crm-viewer.ts`, F-137), and never an archived board.
  const visible = sql`${await crmItemsVisible(ctx)} and b.archived_at is null`;
  const found = await db.execute<{
    id: string;
    board_id: string;
    board_kind: string;
    name: string;
    amount: string | null;
    currency: string | null;
    stage: string | null;
  }>(sql`
    select i.id::text as id, i.board_id::text as board_id, b.kind::text as board_kind, i.name,
           i.values #>> '{deal_value,amount}' as amount, i.values #>> '{deal_value,currency}' as currency,
           (select l ->> 'name' from ${crmRead.columns(ctx.orgId)} c,
              jsonb_array_elements(case when jsonb_typeof(c.settings -> 'labels') = 'array'
                                        then c.settings -> 'labels' else '[]'::jsonb end) l
             where c.board_id = i.board_id and c.key = 'stage' and c.deleted_at is null
               and l ->> 'id' = i.values #>> '{stage,labelId}' limit 1) as stage
      from ${crmRead.items(ctx.orgId)} i
      join ${crmRead.boards(ctx.orgId)} b on b.id = i.board_id
     where i.id = ${itemId}::uuid and i.deleted_at is null and i.archived_at is null
       and ${visible}
     limit 1`);
  const deal = found.rows[0];
  if (!deal) return null;
  const href = crmItemUrl(ctx.orgSlug, deal.board_id, deal.id);
  const amount = deal.amount && /^-?\d+(\.\d+)?$/.test(deal.amount) ? Number(deal.amount) : null;
  return {
    href,
    facts: [
      // A project can be linked to an account in place of a deal.
      { label: deal.board_kind === 'accounts' ? 'Account' : 'Deal', value: deal.name, href },
      ...(deal.stage ? [{ label: 'Stage', value: deal.stage }] : []),
      ...(amount === null ? [] : [{ label: 'Value', value: formatMoney(amount, deal.currency ?? 'USD') }]),
    ],
  };
}

/** What the linked Pulse jobs earn. Pulse checks the person again and hides money it does not show them. */
export async function profitSection(
  ctx: DomainContext,
  project: { readonly id: string; readonly name: string; readonly crmCustomerId?: string | null },
): Promise<SectionContent | null> {
  const profit = await pulseProfit(ctx, project);
  if (!profit.available || profit.moneyHidden || !profit.totals || profit.jobs.length === 0) return null;
  const { totals } = profit;
  const money = (label: string, cents: number | null) =>
    cents === null ? [] : [{ label, value: formatCents(cents) }];
  return {
    href: profit.pulseUrl,
    facts: [
      { label: 'Jobs', value: String(totals.jobs) },
      ...money('Revenue', totals.revenueCents),
      ...money('Cost', totals.costCents),
      ...money('Profit', totals.profitCents),
      ...(totals.marginBp === null ? [] : [{ label: 'Margin', value: formatMarginBp(totals.marginBp) }]),
    ],
    rows: profit.jobs.slice(0, 5).map((job) => ({ id: job.id, title: job.name, href: job.url })),
  };
}
