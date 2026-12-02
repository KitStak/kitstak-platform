'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { withThemeParam } from '@kitstak/ui/theme-handoff';
import { Bell, BookOpen, CircleHelp, ClipboardPen, Keyboard, LayoutGrid, LifeBuoy, Rocket, Search } from 'lucide-react';
import { AppSwitcher } from '@kitstak/ui/app-switcher';
import {
  CountBadge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  Tooltip,
  useModKey,
} from '@/components/ui';
import { routes } from '@/lib/routes';
import { Logo, PulseMark } from './logo';
import { MobileNav } from './mobile-nav';
import { onLogWork } from './nav-model';
import { OrgSwitcher } from './org-switcher';
import { useShell } from './shell-context';
import { useShellStore } from './store';
import { ThemeToggle } from './theme-toggle';
import { TopNav } from './top-nav';
import { UserMenu } from './user-menu';

function HelpMenu() {
  const router = useRouter();
  const openShortcuts = useShellStore((state) => state.openShortcuts);
  const { appUrls } = useShell();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Help" icon={<CircleHelp aria-hidden />} data-testid="help-menu" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem icon={<Rocket aria-hidden />} description="Five steps to your first profit number" onSelect={() => router.push(routes.welcome())}>
          Getting started
        </DropdownMenuItem>
        <DropdownMenuItem icon={<BookOpen aria-hidden />} description="Every number explained in plain words" onSelect={() => router.push(routes.settings('math'))}>
          How Pulse does the math
        </DropdownMenuItem>
        <DropdownMenuItem icon={<Keyboard aria-hidden />} shortcut="?" onSelect={openShortcuts}>
          Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={<LifeBuoy aria-hidden />} onSelect={() => window.open('mailto:support@kitstak.com?subject=KitStak%20Pulse%20support', '_self')}>
          Contact support
        </DropdownMenuItem>
        <DropdownMenuItem icon={<LayoutGrid aria-hidden />} onSelect={() => window.location.assign(withThemeParam(appUrls.portal))}>
          KitStak Portal
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * 56px top bar, laid out like the WMS: menu button (below lg), logo, primary navigation, then on
 * the right search, org switcher, Log work, alerts, help, apps, theme and account.
 */
export function TopBar() {
  const { appUrls, modules, notInPlan, planBadges, addHrefs, badges, pulseRole, can } = useShell();
  const mod = useModKey();
  const openPalette = useShellStore((state) => state.openPalette);
  const alerts = badges?.openAlerts ?? 0;
  const hasAccess = pulseRole !== 'none';
  const pathname = usePathname() ?? '/';

  return (
    <header
      role="banner"
      data-testid="top-bar"
      className="relative z-[var(--z-header)] flex h-[var(--topbar-height)] shrink-0 items-center gap-1.5 border-b border-border-subtle bg-panel px-3 lg:px-4"
    >
      <MobileNav />
      <Link
        href={routes.home()}
        className="flex h-9 shrink-0 items-center rounded-md px-1.5 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus lg:mr-1"
      >
        <span className="hidden sm:inline-flex">
          <Logo size={22} />
        </span>
        <PulseMark size={26} className="sm:hidden" />
        <span className="sr-only">KitStak Pulse home</span>
      </Link>
      <TopNav />

      <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-1.5 lg:shrink-0">
        <Tooltip
          content={
            <span className="flex items-center gap-1.5">
              Search and commands <Kbd>{mod}</Kbd>
              <Kbd>K</Kbd>
            </span>
          }
        >
          <button
            type="button"
            onClick={() => openPalette()}
            data-search-trigger=""
            data-testid="topbar-search"
            aria-label="Search and commands"
            aria-keyshortcuts="Control+K Meta+K"
            className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-sunken text-xs text-fg-secondary transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus 2xl:w-52 2xl:justify-start 2xl:px-3"
          >
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Search aria-hidden className="size-3.5 shrink-0" />
              <span className="hidden min-w-0 flex-1 truncate text-left 2xl:inline">Search</span>
              <span className="hidden items-center gap-0.5 2xl:inline-flex">
                <Kbd>{mod}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </span>
          </button>
        </Tooltip>
        <OrgSwitcher />
        {can('production:log') && !onLogWork(pathname) ? (
          <Tooltip
            content={
              <span className="flex items-center gap-1.5">
                Log work <Kbd>L</Kbd>
              </span>
            }
          >
            <Link
              href={routes.log()}
              data-testid="topbar-log-work"
              aria-keyshortcuts="L"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-input bg-panel px-2.5 text-sm font-medium text-fg transition-colors hover:border-border-input-hover hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus sm:px-3"
            >
              <ClipboardPen aria-hidden className="size-4" />
              {/* Icon only on phones and where the top nav needs the room (lg to xl). */}
              <span className="sr-only sm:not-sr-only lg:sr-only xl:not-sr-only">Log work</span>
            </Link>
          </Tooltip>
        ) : null}
        <nav aria-label="Quick actions" className="flex shrink-0 items-center gap-0.5">
          {hasAccess ? (
            <Link
              href={routes.alerts()}
              aria-label={alerts > 0 ? `Alerts (${alerts} open)` : 'Alerts'}
              data-testid="topbar-alerts"
              className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-md text-icon hover:bg-hover hover:text-icon-strong focus-visible:outline-2 focus-visible:outline-focus"
            >
              <Bell aria-hidden className="size-[18px]" />
              {alerts > 0 ? (
                <span className="absolute -top-0.5 -right-0.5">
                  <CountBadge count={alerts} ringClassName="ring-[var(--surface-panel)]" />
                </span>
              ) : null}
            </Link>
          ) : null}
          <span className="hidden sm:contents">
            <HelpMenu />
          </span>
        </nav>
        <AppSwitcher
          current="pulse"
          urls={appUrls}
          entitled={{ crm: modules.crm, wms: modules.wms, projects: modules.projects, pulse: modules.pulse, crew: Boolean(appUrls.crew), ledger: Boolean(appUrls.ledger) }}
          notInPlan={notInPlan}
          planBadges={planBadges}
          addHref={addHrefs ? (app) => (app === 'portal' ? undefined : addHrefs[app]) ?? `${appUrls.portal}/billing/plan?add=${app}` : undefined}
        />
        <ThemeToggle className="hidden sm:inline-flex" />
        <UserMenu />
      </div>
    </header>
  );
}
