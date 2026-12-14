'use client';
/**
 * Signed in application frame (same anatomy as Pulse): a 56px top bar that carries the primary
 * navigation, then the page across the full width. Hosts the global surfaces every page can open:
 * the command palette and the shortcuts sheet. The plan banner (trial, payment and view only
 * notices) sits under the top bar; in view only the server refuses every change.
 */
import { usePathname } from 'next/navigation';
import { ViewOnlyGuard, ViewOnlyPage, WRITE_LABEL, isWritePath } from '@kitstak/ui/view-only';
import type { ReactNode } from 'react';
import { PlanBanner } from '@kitstak/ui/plan-banner';
import { CommandPalette } from '@/features/command/command-palette';
import { ShellProvider, type ShellContextValue } from './shell-context';
import { ShortcutsDialog } from './shortcuts-dialog';
import { TopBar } from './top-bar';
import { useShellHotkeys } from './use-shell-hotkeys';

export interface AppShellProps {
  readonly context: ShellContextValue;
  readonly children: ReactNode;
}

const WRITE_PATHS = [
  '/bills/new',
  '/expenses/new',
  '/import/new',
  '/invoices/estimates/new',
  '/invoices/new',
  '/journal/new',
  '/payments/new',
] as const;

function Hotkeys() {
  useShellHotkeys();
  return null;
}

export function AppShell({ context, children }: AppShellProps) {
  const pathname = usePathname();
  const readOnly = context.plan?.access === 'read_only';
  const notice = context.plan?.notice ?? null;
  return (
    <ShellProvider value={context}>
      <Hotkeys />
      <ViewOnlyGuard
        active={readOnly}
        notice={notice}
        pathname={pathname}
        writePaths={WRITE_PATHS}
        writeLabel={WRITE_LABEL}
        writePage="inline"
      />
      <a
        href="#main-content"
        className="sr-only fixed top-2 left-2 z-[var(--z-toast)] rounded-md bg-primary px-3 py-2 font-semibold text-primary-fg focus:not-sr-only"
      >
        Skip to content
      </a>
      <div data-testid="app-shell" className="flex h-dvh min-h-[480px] flex-col overflow-hidden bg-app">
        <TopBar />
        <PlanBanner notice={context.plan?.notice ?? null} dismissible />
        <main
          id="main-content"
          tabIndex={-1}
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-app outline-none"
        >
          <div className="h-full overflow-auto">
            {readOnly && isWritePath(pathname, WRITE_PATHS) ? <ViewOnlyPage notice={notice} /> : children}
          </div>
        </main>
      </div>
      <CommandPalette />
      <ShortcutsDialog />
    </ShellProvider>
  );
}
