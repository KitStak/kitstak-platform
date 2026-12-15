import Link from 'next/link';
import { routes } from '@/lib/routes';

const guidance = {
  'work_order.released.v1': {
    source: 'WMS',
    next: 'Check the release against today’s scheduled builds before starting work.',
    href: routes.programsToday(),
    label: 'View today’s builds',
  },
  'inventory.received.v1': {
    source: 'WMS',
    next: 'For damaged or missing units, check the receipt discrepancy recipe for an existing task before creating one.',
    href: '#cross-app-active-title',
    label: 'Check active recipes',
  },
  'time_entry.approved.v1': {
    source: 'Crew',
    next: 'Reconcile approved hours with job assignments in Crew. Review unassigned time before allocating labor.',
    href: routes.projects(),
    label: 'Review projects',
  },
  'invoice.paid.v1': {
    source: 'Ledger',
    next: 'Match the payment to its program charges. Confirm the current balance in Ledger before closing billing.',
    href: routes.programs(),
    label: 'Review programs',
  },
} as const;

export type Handoff = { id: string; kind: keyof typeof guidance; text: string; occurredAt: string };

export function RecentHandoffs({
  items,
  canView,
  showRecipes,
}: {
  items: readonly Handoff[];
  canView: boolean;
  showRecipes: boolean;
}) {
  if (!canView || !items.length) return null;
  return (
    <section aria-label="Recent handoffs" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold text-fg">Recent handoffs</h2>
      <p className="text-sm text-fg-secondary">
        These reports reflect the time of each update. Check the source app for current status.
      </p>
      <ul className="divide-y divide-border">
        {items.map((item) => {
          const guide = guidance[item.kind];
          if (!guide) return null;
          return (
            <li key={item.id} className="grid gap-1 py-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2 text-xs text-fg-secondary">
                <span>{guide.source}</span>
                <time dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString()}</time>
              </div>
              <p className="break-words font-medium text-fg">{item.text}</p>
              <p className="text-fg-secondary">{guide.next}</p>
              {showRecipes || item.kind !== 'inventory.received.v1' ? (
                <Link href={guide.href} className="w-fit underline">
                  {guide.label}
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
