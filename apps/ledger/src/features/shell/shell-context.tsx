'use client';
/**
 * Request scoped shell context, filled by the (app) layout on the server: who is signed in, the
 * active org and role, their Ledger role and rights, every org they belong to, sibling app URLs
 * and module flags. Read it anywhere with `useShell()`.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { AppSwitcherBilledAppId } from '@kitstak/ui/app-switcher';
import type { PlanBannerNotice } from '@kitstak/ui/plan-banner';
import type { AppSwitcherPlanBadge } from '@kitstak/ui/plan-badges';
import type { LedgerRight, LedgerRole, OrgRole } from '@/lib/permissions';
import type { BadgeKey } from '@/lib/nav';

export interface ShellOrg {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  readonly role: OrgRole;
}

/** Live counts shown as badges in the navigation. Leave a count out when it is not known. */
export type ShellBadges = Partial<Record<BadgeKey, number>>;

export interface ShellAppUrls {
  readonly portal: string;
  readonly crm: string;
  readonly wms: string;
  readonly projects: string;
  readonly pulse: string;
  readonly crew: string;
  readonly ledger: string;
}

/** The apps a plan holds (the switcher's billed rows other than the Portal). */
export type ShellProductId = Exclude<AppSwitcherBilledAppId, 'portal'>;

/** Which apps the org may open (app switcher locks). */
export type ShellModules = Readonly<Record<ShellProductId, boolean>>;

export interface ShellPlan {
  /** `read_only` = view only: everything opens and reads, every change is refused by the server. */
  readonly access: 'full' | 'read_only';
  /** The plan banner under the top bar, or null. Words and link come from `@kitstak/billing`. */
  readonly notice: PlanBannerNotice | null;
}

/** What the app switcher needs, in the shell and in the lock screen frame. */
export interface ShellSwitcherProps {
  readonly urls: ShellAppUrls;
  readonly modules: ShellModules;
  /** Plan state per app (Trial, Active, Payment due, View only, Not in your plan, Included). */
  readonly planBadges?: Readonly<Partial<Record<ShellProductId, AppSwitcherPlanBadge>>>;
  /** Where a row that is not in the plan goes: the Portal plan picker with that app turned on. */
  readonly addHrefs?: Readonly<Record<ShellProductId, string>>;
}

export interface ShellContextValue {
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly image: string | null;
  };
  readonly org: ShellOrg;
  readonly orgRole: OrgRole;
  readonly orgs: readonly ShellOrg[];
  readonly ledgerRole: LedgerRole;
  readonly rights: readonly LedgerRight[];
  readonly appUrls: ShellAppUrls;
  /** Which apps the org is licensed for (app switcher locks). */
  readonly modules: ShellModules;
  readonly planBadges?: ShellSwitcherProps['planBadges'];
  readonly addHrefs?: ShellSwitcherProps['addHrefs'];
  /** The organization's plan as the shell needs it. Omitted outside the signed in app. */
  readonly plan?: ShellPlan;
  readonly badges?: ShellBadges;
  /** The reader's latest notifications, worded for them on the server. */
  readonly notifications?: { readonly rows: readonly ShellNotification[]; readonly unread: number };
}

export interface ShellNotification {
  readonly id: string;
  readonly text: string;
  readonly url: string | null;
  readonly unread: boolean;
  readonly at: string;
}

interface ShellContextApi extends ShellContextValue {
  /** Ledger right check (pure; the server re-checks). */
  readonly can: (right: LedgerRight) => boolean;
}

const ShellContext = createContext<ShellContextApi | null>(null);

export function ShellProvider({
  value,
  children,
}: {
  readonly value: ShellContextValue;
  readonly children: ReactNode;
}) {
  const api = useMemo<ShellContextApi>(
    () => ({ ...value, can: (right) => value.rights.includes(right) }),
    [value],
  );
  return <ShellContext.Provider value={api}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellContextApi {
  const context = useContext(ShellContext);
  if (!context) throw new Error('useShell must be used inside the signed in app shell');
  return context;
}

/** Same as useShell but null outside the shell (public pages). */
export function useOptionalShell(): ShellContextApi | null {
  return useContext(ShellContext);
}
