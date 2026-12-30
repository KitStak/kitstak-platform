/**
 * Seats, warehouses and Crew people from real counts (docs/billing/CONTRACTS.md section 11.9, SPEC 8.5). Nothing
 * here changes a charge: the counts set the floors in the picker and drive the limit checks.
 */
import { and, eq, gt, sql } from 'drizzle-orm';
import { billingSubscriptions, invitation, member } from '@kitstak/db/schema';
import { findWmsTenantSchema, wmsTable } from '@kitstak/db/wms-tenants';
import {
  CATALOG,
  formatMoney,
  normalizeSelection,
  type PlanSelection,
  productListLabel,
  quantityFor,
  seatLimitFor,
} from '../catalog';
import { isLiveSubscriptionStatus } from '../plan-state';
import { quote } from '../quote';
import { type BillingReadDb, isUuid, rows } from './db';
import { isFreeRole, usesSeat } from './roles';

/**
 * A seat is used by each member of the org whose role does not start with `deactivated:` and is not
 * made only of free roles (guests). Pending invites count when they are pending, not expired, and
 * their role is not free.
 */
export async function countBillableSeats(
  db: BillingReadDb,
  orgId: string,
  options?: { ignoreInvitationId?: string; ignoreInviteEmail?: string; now?: Date },
): Promise<{ used: number; pendingInvites: number }> {
  const members = await db.select({ role: member.role }).from(member).where(eq(member.organizationId, orgId));
  const used = members.filter((row) => usesSeat(row.role)).length;

  const now = options?.now ?? new Date();
  const invites = await db
    .select({ id: invitation.id, role: invitation.role, email: invitation.email })
    .from(invitation)
    .where(
      and(
        eq(invitation.organizationId, orgId),
        eq(invitation.status, 'pending'),
        gt(invitation.expiresAt, now),
      ),
    );
  const ignoreEmail = options?.ignoreInviteEmail?.trim().toLowerCase();
  const pendingInvites = invites.filter((row) => {
    if (options?.ignoreInvitationId && row.id === options.ignoreInvitationId) return false;
    if (ignoreEmail && row.email.trim().toLowerCase() === ignoreEmail) return false;
    return !isFreeRole(row.role ?? 'member');
  }).length;
  return { used, pendingInvites };
}

/** Active rows in the org's WMS schema (core.wms_tenants). null when the org has no active WMS schema. */
export async function countWarehouses(db: BillingReadDb, orgId: string): Promise<number | null> {
  if (!isUuid(orgId)) return null;
  try {
    // `findWmsTenantSchema` validates the schema name before it is ever used as an identifier.
    const schemaName = await findWmsTenantSchema(
      db as unknown as Parameters<typeof findWmsTenantSchema>[0],
      orgId,
    );
    if (!schemaName) return null;
    const result = await db.execute(
      sql`SELECT count(*)::int AS "count" FROM ${wmsTable(schemaName, 'warehouses')} WHERE "is_active" = true`,
    );
    return Number(rows<{ count: number | string }>(result)[0]?.count ?? 0);
  } catch {
    // No WMS tables in this database (or not readable): the org has no warehouse to count.
    return null;
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * People on the floor in Crew on `onDate` (default today, UTC): the count the $4 Crew price is for.
 * Same rule as `countBillablePeople` in @kitstak/crew-bridge (docs/crew/SPEC.md 8.1): status active,
 * not removed, not a sample, started on or before the date (or no start date) and not ended before
 * it. Temps count. Replicated here, guarded, so billing does not take a package dependency on Crew.
 * null when the Crew tables are not in this database (or not readable).
 */
export async function countPeopleOnFloor(
  db: BillingReadDb,
  orgId: string,
  options?: { onDate?: string; now?: Date },
): Promise<number | null> {
  if (!isUuid(orgId)) return null;
  const onDate = options?.onDate ?? (options?.now ?? new Date()).toISOString().slice(0, 10);
  if (!ISO_DATE.test(onDate)) return null;
  try {
    const installed = rows<{ installed: boolean }>(
      await db.execute(sql`SELECT to_regclass('crew.people') IS NOT NULL AS "installed"`),
    )[0]?.installed;
    if (installed !== true) return null;
    const result = await db.execute(
      sql`SELECT count(*)::int AS "count" FROM crew.people
           WHERE org_id = ${orgId} AND deleted_at IS NULL AND is_sample = false AND status = 'active'
             AND (start_date IS NULL OR start_date <= ${onDate}::date)
             AND (end_date IS NULL OR end_date >= ${onDate}::date)`,
    );
    return Number(rows<{ count: number | string }>(result)[0]?.count ?? 0);
  } catch {
    // Crew tables missing or not readable: the org has no one to count.
    return null;
  }
}

interface LivePlan {
  readonly selection: PlanSelection;
  readonly hasWms: boolean;
  readonly hasCrew: boolean;
}

/** The paid plan of an org when its subscription is live, else null. */
async function livePlan(db: BillingReadDb, orgId: string): Promise<LivePlan | null> {
  const [row] = await db
    .select({
      status: billingSubscriptions.status,
      interval: billingSubscriptions.interval,
      seats: billingSubscriptions.seats,
      warehouses: billingSubscriptions.warehouses,
      people: billingSubscriptions.people,
      items: billingSubscriptions.items,
    })
    .from(billingSubscriptions)
    .where(eq(billingSubscriptions.orgId, orgId));
  if (!row || !isLiveSubscriptionStatus(row.status)) return null;
  const selection = normalizeSelection({
    products: row.items.map((item) => item.product),
    seats: row.seats,
    warehouses: row.warehouses,
    people: row.people,
    interval: row.interval,
  });
  return {
    selection,
    hasWms: selection.products.includes('wms'),
    hasCrew: selection.products.includes('crew'),
  };
}

/**
 * May `adding` more people with this role join? Always yes for a free role, with no paid plan (no
 * limits during trials), and when the plan has no seat limit.
 *
 * The count waits for its turn in the organization (DB-05). A caller that checks and then writes in one
 * transaction holds the turn until it commits, so two of them never take the same last seat. Outside a
 * transaction the turn ends with the count, and the caller counts again after its write.
 */
export async function checkSeatAvailable(
  db: BillingReadDb,
  input: {
    orgId: string;
    adding: number;
    role: string;
    ignoreInvitationId?: string;
    ignoreInviteEmail?: string;
  },
): Promise<
  | { ok: true }
  | { ok: false; code: 'seat_limit'; message: string; limit: number; used: number; pulseOnly: boolean }
> {
  if (isFreeRole(input.role)) return { ok: true };
  const plan = await livePlan(db, input.orgId);
  if (!plan) return { ok: true };
  const limit = seatLimitFor(plan.selection);
  if (limit === null) return { ok: true };
  // On its own, so the count below sees what the holder before us committed.
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kitstak-seats:${input.orgId}`}, 0))`);
  const { used, pendingInvites } = await countBillableSeats(db, input.orgId, {
    ...(input.ignoreInvitationId ? { ignoreInvitationId: input.ignoreInvitationId } : {}),
    ...(input.ignoreInviteEmail ? { ignoreInviteEmail: input.ignoreInviteEmail } : {}),
  });
  if (used + pendingInvites + Math.max(0, input.adding) <= limit) return { ok: true };
  // `pulseOnly`: no per user app, so a flat app (Pulse, Ledger or both) sets the limit. Name kept for callers.
  const pulseOnly = !plan.selection.products.some((id) => CATALOG.products[id].quantityFrom === 'seats');
  const flat = plan.selection.products.filter((id) => CATALOG.products[id].includedSeats !== null);
  const message = pulseOnly
    ? `${productListLabel(flat)} ${flat.length === 1 ? 'covers' : 'cover'} up to ${limit} seats. For a bigger team, talk to us.`
    : `All ${limit} ${limit === 1 ? 'seat is' : 'seats are'} in use. Add a seat in Billing, then invite again.`;
  return { ok: false, code: 'seat_limit', message, limit, used, pulseOnly };
}

/**
 * What one more unit adds to each bill: the whole plan priced after minus before. With the bundle
 * rule the largest app pays its full price, so this is not always the unit price of the app.
 */
function addOneCents(
  selection: PlanSelection,
  change: Partial<Pick<PlanSelection, 'warehouses' | 'people'>>,
): number {
  return quote({ ...selection, ...change }).totalCents - quote(selection).totalCents;
}

/** May `adding` more warehouses be created? Always yes with no paid plan and when WMS is not paid for. */
export async function checkWarehouseAvailable(
  db: BillingReadDb,
  input: { orgId: string; adding: number },
): Promise<
  { ok: true } | { ok: false; code: 'warehouse_limit'; message: string; paid: number; used: number }
> {
  const plan = await livePlan(db, input.orgId);
  if (!plan || !plan.hasWms) return { ok: true };
  const paid = plan.selection.warehouses;
  const used = (await countWarehouses(db, input.orgId)) ?? 0;
  if (used + Math.max(0, input.adding) <= paid) return { ok: true };
  const unit = addOneCents(plan.selection, { warehouses: plan.selection.warehouses + 1 });
  const period = plan.selection.interval === 'yearly' ? 'year' : 'month';
  const message = `Your plan covers ${paid} ${paid === 1 ? 'warehouse' : 'warehouses'}. Add one more for ${formatMoney(unit)} more per ${period}.`;
  return { ok: false, code: 'warehouse_limit', message, paid, used };
}

/**
 * May `adding` more people be put on the floor in Crew? Always yes with no live paid plan (no limits
 * during trials) and when Crew is not paid for.
 */
export async function checkPeopleAvailable(
  db: BillingReadDb,
  input: { orgId: string; adding: number },
): Promise<{ ok: true } | { ok: false; code: 'people_limit'; message: string; paid: number; used: number }> {
  const plan = await livePlan(db, input.orgId);
  if (!plan || !plan.hasCrew) return { ok: true };
  // Crew charges for at least 5 people, so a plan with fewer on the floor still covers 5.
  const paid = quantityFor('crew', plan.selection);
  const used = (await countPeopleOnFloor(db, input.orgId)) ?? 0;
  if (used + Math.max(0, input.adding) <= paid) return { ok: true };
  const unit = addOneCents(plan.selection, { people: paid + 1 });
  const period = plan.selection.interval === 'yearly' ? 'year' : 'month';
  const message = `Your plan covers ${paid} ${paid === 1 ? 'person' : 'people'}. Add one more for ${formatMoney(unit)} more per ${period}.`;
  return { ok: false, code: 'people_limit', message, paid, used };
}
