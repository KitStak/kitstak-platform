'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { trailFor } from '@/config/breadcrumb-trail';
import { breadcrumbsFor, resolveRoute, type Crumb } from '@/config/route-registry';
import { cn } from '@/lib/utils';

export type { Crumb };

/**
 * The trail to a record's parent list (docs/design/UI-NOISE.md rule 1). Nothing is drawn for a
 * page the navigation or a tab strip links to: `trailFor` is empty there. "Home" is drawn only
 * when a nested page has no other way back.
 * Phones (below `md`): the trail collapses to a back chevron and the nearest linkable parent
 * ("< Shipment orders").
 */
export function Breadcrumbs({
  items,
  className,
}: {
  readonly items: readonly Crumb[];
  readonly className?: string;
}) {
  const pathname = usePathname();
  const trail = trailFor(items, pathname);
  const parents = items.length > 0 ? trail.slice(0, -1) : trail;
  const parent = [...parents].reverse().find((c) => Boolean(c.href));
  if (!parent?.href) return null;
  return (
    <nav aria-label="Breadcrumb" className={cn('text-xs text-fg-muted', className)}>
      <Link
        href={parent.href}
        className="flex w-fit items-center gap-0.5 rounded font-medium transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30 md:hidden"
      >
        <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
        {parent.label}
      </Link>
      <ol className="hidden flex-wrap items-center gap-1 md:flex">
        {trail.map((item, index) => {
          const last = items.length > 0 && index === trail.length - 1;
          return (
            <li key={`${item.label}-${index}`} className="flex items-center gap-1">
              {index > 0 ? <ChevronRight className="h-3 w-3" aria-hidden /> : null}
              {item.href && !last ? (
                <Link
                  href={item.href}
                  className="rounded transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  className={last ? 'font-medium text-fg' : undefined}
                  aria-current={last ? 'page' : undefined}
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Breadcrumbs derived from the nav config for the current route. */
export function AutoBreadcrumbs({
  currentLabel,
  fallbackLabel,
  className,
}: {
  readonly currentLabel?: string;
  /** Name of the page when the route registry does not know it (the page title). */
  readonly fallbackLabel?: string;
  readonly className?: string;
}) {
  const pathname = usePathname();
  const items = React.useMemo(() => {
    const label = currentLabel ?? (resolveRoute(pathname ?? '') ? undefined : fallbackLabel);
    return breadcrumbsFor(pathname ?? '', label);
  }, [pathname, currentLabel, fallbackLabel]);
  return <Breadcrumbs items={items} className={className} />;
}
