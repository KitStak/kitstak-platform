'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { PAGE_TAB_GROUPS, type PageTabGroupKey } from '@/config/page-tabs';
import {
  activePageTab,
  PageTabs,
  UnderlineTabs as UiUnderlineTabs,
  type PageTabItem,
} from '@/components/ui/tabs';
import { isSameLabel } from '@/lib/list-state';
import { cn } from '@/lib/utils';
import { AutoBreadcrumbs, Breadcrumbs, type Crumb } from './breadcrumbs';
import { useShellAllows } from './shell-context';

export { Breadcrumbs, AutoBreadcrumbs, type Crumb };

function BetaTag() {
  return (
    <span className="ml-1 rounded-sm bg-muted px-1 py-px text-2xs font-medium text-fg-secondary">Beta</span>
  );
}

/** The viewer's tabs for a config group (empty when fewer than two are left: one tab is not a strip). */
function useGroupTabs(group: PageTabGroupKey | null): readonly (PageTabItem & { readonly text: string })[] {
  const allows = useShellAllows();
  return React.useMemo(() => {
    if (!group) return [];
    const tabs = PAGE_TAB_GROUPS[group].filter((t) => allows(t.permission));
    if (tabs.length < 2) return [];
    return tabs.map((t) => ({
      href: t.href,
      exact: t.exact,
      match: t.match,
      text: t.label,
      label: t.badge ? (
        <>
          {t.label}
          <BetaTag />
        </>
      ) : (
        t.label
      ),
    }));
  }, [group, allows]);
}

/** Route tabs for a config group, filtered by the viewer's permissions. */
export function GroupTabs({
  group,
  className,
}: {
  readonly group: PageTabGroupKey;
  readonly className?: string;
}) {
  const tabs = useGroupTabs(group);
  if (tabs.length === 0) return null;
  return <PageTabs tabs={tabs} className={className} ariaLabel={`${group} sections`} />;
}

function textOf(tab: PageTabItem & { readonly text?: string }): string | null {
  if (tab.text !== undefined) return tab.text;
  return typeof tab.label === 'string' ? tab.label : null;
}

export interface PageHeaderProps {
  /** Crumbs of a record or nested page. Omit to derive them from the nav config for the current route. */
  readonly breadcrumbs?: readonly Crumb[];
  /** Replaces the last derived crumb (e.g. an order code on a detail page). */
  readonly crumbLabel?: string;
  readonly title: string;
  /** Shorter H1 for phones (<md), where long titles wrap and eat the compact chrome budget. */
  readonly mobileTitle?: string;
  /** Only for a fact the page does not show elsewhere; never a sentence that says what the page is. */
  readonly helper?: React.ReactNode;
  /** Contextual doc link appended to the helper ("Learn more about LP types"). */
  readonly helperLink?: { readonly href: string; readonly label: string };
  /** Secondary actions, top-right. More than one secondary goes into `MoreActions`. */
  readonly actions?: React.ReactNode;
  /**
   * The page's one crimson action. On a list page pass the same node as the grid's `emptyAction`:
   * while the empty state shows it, the header hides its copy (globals.css, `data-slot="page-primary"`).
   */
  readonly primary?: React.ReactNode;
  /**
   * Keep `primary` on screen whatever the empty state shows. For pages that leave `primary` out
   * themselves while their empty state carries the action (Locations, F-30).
   */
  readonly pinPrimary?: boolean;
  /** Route tab strip: a `page-tabs.ts` group or explicit tabs. */
  readonly tabs?: PageTabGroupKey | readonly PageTabItem[];
  readonly className?: string;
  /** Optional help/doc deep link shown next to the H1 (REQ-R7-5). */
  readonly helpHref?: string;
}

function HelpLink({ href, title }: { readonly href: string; readonly title: string }) {
  return (
    <a
      data-slot="page-help"
      href={href}
      target="_blank"
      rel="noopener"
      aria-label={`Help: ${title}`}
      className="rounded text-xs font-medium text-fg-secondary underline-offset-2 hover:text-fg hover:underline"
    >
      Help
    </a>
  );
}

function HeaderActions({
  actions,
  primary,
  pinPrimary,
}: Pick<PageHeaderProps, 'actions' | 'primary' | 'pinPrimary'>) {
  // A passed but empty slot still renders: permissions resolve on the client, and a slot that comes and
  // goes would make the server markup differ.
  if (actions === undefined && primary === undefined) return null;
  return (
    <div data-slot="page-actions" className="flex flex-wrap items-center gap-2 empty:hidden">
      {actions}
      {primary === undefined ? null : (
        <span data-slot="page-primary" data-pinned={pinPrimary ? '' : undefined} className="contents">
          {primary}
        </span>
      )}
    </div>
  );
}

function HeaderHelper({ helper, helperLink }: Pick<PageHeaderProps, 'helper' | 'helperLink'>) {
  if (!helper && !helperLink) return null;
  return (
    <p data-slot="page-helper" className="mt-0.5 max-w-[720px] text-sm text-fg-muted text-pretty">
      {helper}
      {helperLink ? (
        <>
          {helper ? ' ' : null}
          <a
            href={helperLink.href}
            className="font-medium text-fg-secondary underline underline-offset-2 hover:text-fg"
          >
            {helperLink.label}
          </a>
        </>
      ) : null}
    </p>
  );
}

/**
 * Page chrome (BUILD_PLAN 0.3, docs/design/UI-NOISE.md rule 1): a trail on records only, then at most
 * two rows. When the active tab has the same words as the title, the tabs are the header: the H1 is
 * for screen readers and the tabs share one row with the actions.
 */
export function PageHeader({
  breadcrumbs,
  crumbLabel,
  title,
  mobileTitle,
  helper,
  helperLink,
  actions,
  primary,
  pinPrimary,
  tabs,
  className,
  helpHref,
}: PageHeaderProps) {
  const pathname = usePathname();
  const groupKey = typeof tabs === 'string' ? tabs : null;
  const groupTabs = useGroupTabs(groupKey);
  const items: readonly PageTabItem[] = typeof tabs === 'string' || !tabs ? groupTabs : tabs;
  const hasStrip = items.length > 1;
  const activeHref = hasStrip ? activePageTab(items, pathname ?? '') : null;
  const activeTab = items.find((t) => t.href === activeHref);
  const activeText = activeTab ? textOf(activeTab) : null;
  const merged = activeText !== null && isSameLabel(activeText, title);
  const stripLabel = groupKey ? `${groupKey} sections` : undefined;

  if (merged) {
    return (
      <div className={cn('pt-2', className)}>
        <h1 className="sr-only">{title}</h1>
        {/* One row from md up; on phones the tabs scroll in their own row and the actions follow. */}
        <div className="flex min-w-0 flex-col md:flex-row md:items-center md:gap-x-4 md:px-6 md:shadow-[inset_0_-1px_0_var(--border-subtle)]">
          <PageTabs
            tabs={items}
            className="w-full min-w-0 max-w-full max-md:px-6 md:w-auto md:flex-1 md:px-0 md:shadow-none"
            ariaLabel={stripLabel}
          />
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-3 px-6 py-1.5 empty:hidden md:px-0 md:py-1">
            {helpHref ? <HelpLink href={helpHref} title={title} /> : null}
            <HeaderActions actions={actions} primary={primary} pinPrimary={pinPrimary} />
          </div>
        </div>
        {helper || helperLink ? (
          <div className="px-6 pt-1.5">
            <HeaderHelper helper={helper} helperLink={helperLink} />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn('pt-3', className)}>
      <div className="px-6">
        {breadcrumbs ? (
          <Breadcrumbs items={breadcrumbs} />
        ) : (
          <AutoBreadcrumbs currentLabel={crumbLabel} fallbackLabel={title} />
        )}
        {/* H1 with the helper left-aligned beneath it; CTAs top-right (DESIGN_SPEC page header). */}
        <div className="mt-1.5 flex min-h-8 flex-wrap items-start justify-between gap-x-4 gap-y-2">
          {/* One row everywhere: on phones the title shares its row with the primary CTA
              (the chrome stack must stay short); the helper is below and wraps freely. */}
          <div className="min-w-0 flex-1 basis-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-[-0.01em] text-fg">
                {mobileTitle ? (
                  <>
                    <span className="md:hidden">{mobileTitle}</span>
                    <span className="hidden md:inline">{title}</span>
                  </>
                ) : (
                  title
                )}
              </h1>
              {helpHref ? <HelpLink href={helpHref} title={title} /> : null}
            </div>
            <HeaderHelper helper={helper} helperLink={helperLink} />
          </div>
          <HeaderActions actions={actions} primary={primary} pinPrimary={pinPrimary} />
        </div>
      </div>
      {hasStrip ? <PageTabs tabs={items} className="mt-2" ariaLabel={stripLabel} /> : null}
    </div>
  );
}

/** Legacy state-driven tabs (pre-F4 pages). New pages use route tabs via `tabs`. */
export function UnderlineTabs({
  tabs,
  active,
  onChange,
  className,
}: {
  tabs: { key: string; label: string; count?: number }[];
  active: string;
  onChange: (key: string) => void;
  className?: string;
}) {
  return <UiUnderlineTabs tabs={tabs} active={active} onChange={onChange} className={className} />;
}
