import 'server-only';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { closedMonths } from '@/server/domain/close';
import type { DomainContext } from '@/server/domain/_shared';
import { routes } from '@/lib/routes';
import { monthLabel } from './months';

/** "This is in a closed month" on a document page (SPEC 4.11), with what to do instead. Nothing when the month is open. */
export async function ClosedMonthBanner({
  ctx,
  date,
  instead,
}: {
  readonly ctx: DomainContext;
  readonly date: string | null;
  readonly instead: string;
}) {
  if (!date) return null;
  const month = date.slice(0, 7);
  if (!(await closedMonths(ctx)).has(month)) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border border-border-subtle bg-muted px-4 py-3 text-sm text-fg-secondary"
      data-testid="closed-month-banner"
    >
      <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
      <span>
        <Link href={routes.closeMonth(month)} className="font-medium text-fg hover:underline">
          {monthLabel(month)} is closed
        </Link>
        , so this stays as it is. {instead}
      </span>
    </div>
  );
}
