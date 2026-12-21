'use client';
/** Section links inside the Production tab: plain text, the active one underlined. */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/components/ui';
import { routes } from '@/lib/routes';

export const PRODUCTION_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'work-orders', label: 'Work orders' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'lines', label: 'Lines' },
] as const;
export type ProductionSection = (typeof PRODUCTION_SECTIONS)[number]['id'];

export function productionSectionFor(pathname: string, key: string): ProductionSection {
  const base = routes.production(key);
  const rest = pathname.startsWith(base + '/') ? pathname.slice(base.length + 1).split('/')[0] : '';
  return PRODUCTION_SECTIONS.find((s) => s.id === rest)?.id ?? 'overview';
}

export function ProductionNav({
  programKey,
  sections = PRODUCTION_SECTIONS.map((s) => s.id),
}: {
  readonly programKey: string;
  readonly sections?: readonly ProductionSection[];
}) {
  const pathname = usePathname() ?? '';
  const active = productionSectionFor(pathname, programKey);
  return (
    <nav
      aria-label="Production sections"
      className="mx-auto flex w-full max-w-[1240px] gap-5 border-b border-border-subtle px-4 sm:px-6 print:hidden"
      data-testid="production-nav"
    >
      {PRODUCTION_SECTIONS.filter((s) => sections.includes(s.id)).map((section) => {
        const isActive = section.id === active;
        return (
          <Link
            key={section.id}
            href={routes.production(programKey, section.id)}
            prefetch={false}
            aria-current={isActive ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 py-2.5 text-sm outline-none focus-visible:outline-2 focus-visible:outline-focus',
              isActive
                ? 'border-primary font-semibold text-fg'
                : 'border-transparent font-medium text-fg-secondary hover:text-fg',
            )}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
