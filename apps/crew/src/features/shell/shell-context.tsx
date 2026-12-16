'use client';
/**
 * Request scoped shell context, filled by the (app) layout on the server: who is signed in, the
 * active org and role, their Crew role and rights, every org they belong to, sibling app URLs and
 * module flags. Read it anywhere with `useShell()`.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { AppSwitcherBilledAppId } from '@kitstak/ui/app-switcher';
import type { PlanBannerNotice } from '@kitstak/ui/plan-banner';
import type { AppSwitcherPlanBadge } from '@kitstak/ui/plan-badges';
import { canCrew, type CrewAction, type CrewRole, type OrgRole } from '@/lib/permissions';

export interface ShellOrg {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly logo: string | null;
  readonly role: OrgRole;
}

/** Live counts shown as badges in the navigation. Leave a count out when it is not known. */
export interface ShellBadges {
  /** Time cards that need a fix (Phase 4). */
  readonly needsFix?: number;
  /** Time off requests waiting for a decision (Phase 5). */
  readonly timeOff?: number;
}

export interface ShellAppUrls {
  readonly portal: string;
  readonly crm: string;
  readonly wms: string;
  readonly projects: string;
  readonly pulse: string;
  readonly ledger: string;
  readonly crew: string;
}

/** The apps a plan holds (the switcher's billed rows other than the Portal). */
export type ShellProductId = Exclude<AppSwitcherBilledAppId, 'portal'>;

export interface ShellPlan {
  /** `read_only` = view only: everything opens and reads, every change is refused by the server. */
  readonly access: 'full' | 'read_only';
  /** The plan banner under the top bar, or null. Words and link come from `@kitstak/billing`. */
  readonly notice: PlanBannerNotice | null;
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
  readonly grantedActions?: readonly CrewAction[];
  readonly crewRole: CrewRole;
  /** The server fills pay fields only when true (SPEC 3.3). */
  readonly canSeePay: boolean;
  /** The live Crew person linked to this login (phone clock and My work), or null. */
  readonly linkedPersonId: string | null;
  readonly appUrls: ShellAppUrls;
  /** Which apps the org may open (app switcher locks). */
  readonly modules: Readonly<Record<ShellProductId, boolean>>;
  /** Plan state per app (Trial, Active, Payment due, View only, Not in your plan, Included). */
  readonly planBadges?: Readonly<Partial<Record<ShellProductId, AppSwitcherPlanBadge>>>;
  /** The org role is warehouse only: the app switcher lists the Portal, the WMS and Crew alone. */
  readonly warehouseOnly?: boolean;
  /** Where a row that is not in the plan goes: the Portal plan picker with that app turned on. */
  readonly addHrefs?: Readonly<Record<ShellProductId, string>>;
  /** The organization's plan as the shell needs it. Omitted outside the signed in app. */
  readonly plan?: ShellPlan;
  readonly badges?: ShellBadges;
  /** Unread in app notices of the signed in user (schedule and request notices). */
  readonly unreadNotices?: number;
}

interface ShellContextApi extends ShellContextValue {
  /** Crew permission check (pure; the server re-checks). */
  readonly can: (action: CrewAction) => boolean;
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
    () => ({
      ...value,
      can: (action) => value.grantedActions?.includes(action) ?? canCrew(value.crewRole, action),
    }),
    [value],
  );
  return <ShellContext.Provider value={api}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellContextApi {
  const context = useContext(ShellContext);
  if (!context) throw new Error('useShell must be used inside the signed-in app shell');
  return context;
}

/** Same as useShell but null outside the shell (public pages). */
export function useOptionalShell(): ShellContextApi | null {
  return useContext(ShellContext);
}
