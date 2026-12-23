/**
 * The sentence the billing screen shows under an app whose recovery period is running or over
 * (OA-14, ADR-022; docs/architecture/SUBSCRIPTION_LIFECYCLE.md section 3.10). PURE.
 *
 * It says only what the policy does: the data is kept at least until the retention end, the end
 * deletes nothing, and adding the app again brings the same records back. A legal hold is not named
 * to the customer; the line then promises no date.
 */
import { CATALOG, formatDay, type ProductId } from './catalog';

/** The retention state of one app, as `getOrgRetention` in `@kitstak/entitlements` returns it. */
export interface RetentionNoteInput {
  readonly endsAt: Date | null;
  readonly eligible: boolean;
}

export function retentionNote(product: ProductId, retention: RetentionNoteInput, timeZone?: string): string {
  const name = CATALOG.products[product].shortName;
  const restore = `Add ${name} again to pick up where you left off.`;
  if (retention.endsAt === null) return `Your data is kept. ${restore}`;
  const day = formatDay(retention.endsAt, timeZone);
  return retention.eligible
    ? `The recovery period ended on ${day}. Nothing has been deleted. ${restore}`
    : `Your data is kept until at least ${day}. ${restore}`;
}
