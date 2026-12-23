/**
 * Pure rules for the app switcher popup: which apps it shows, how typed text matches them, and how
 * a search answer from the Portal becomes a row. No React and no browser APIs, so it is unit tested.
 */

/**
 * The apps a plan can hold. Crew and Ledger joined on 2026-12-02, when they launched as paid
 * modules. The Portal holds the plan itself.
 */
export type AppSwitcherBilledAppId = 'portal' | 'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger';
/** Every app the switcher can list. Today every app is billed. */
export type AppSwitcherAppId = AppSwitcherBilledAppId;

/** The same strings as `PlanBadge` in `@kitstak/billing` (this package does not import it). */
export type AppSwitcherPlanBadge = 'trial' | 'active' | 'past_due' | 'view_only' | 'not_in_plan' | 'included';

export interface AppSwitcherUrls {
  readonly portal: string;
  readonly crm: string;
  readonly wms: string;
  /** KitStak Projects origin. Omitted → the Projects tile is hidden (app not deployed for this host). */
  readonly projects?: string;
  /** KitStak Pulse origin. Omitted → the Pulse tile is hidden. */
  readonly pulse?: string;
  /** KitStak Crew origin (NEXT_PUBLIC_CREW_URL). Omitted → the Crew tile is hidden. */
  readonly crew?: string;
  /** KitStak Ledger origin (NEXT_PUBLIC_LEDGER_URL). Omitted → the Ledger tile is hidden. */
  readonly ledger?: string;
}

/**
 * Per-module unlock state. Omit the prop entirely to treat every app as open; an omitted
 * `projects`, `pulse`, `crew` or `ledger` flag counts as open so hosts that predate those apps keep
 * working.
 */
export interface AppSwitcherEntitled {
  readonly crm: boolean;
  readonly wms: boolean;
  readonly projects?: boolean;
  readonly pulse?: boolean;
  readonly crew?: boolean;
  readonly ledger?: boolean;
}

/** What decides which apps the popup shows. */
export interface AppSwitcherAccess {
  readonly current: AppSwitcherAppId;
  readonly urls: AppSwitcherUrls;
  readonly entitled?: AppSwitcherEntitled;
  /** Apps this org cannot use on any plan (for example WMS outside the platform org). Hidden. */
  readonly notInPlan?: readonly AppSwitcherAppId[];
  /** Plan state per app, from `AppPlanView.badges`. An app whose badge is `not_in_plan` is hidden. */
  readonly planBadges?: Partial<Record<AppSwitcherBilledAppId, AppSwitcherPlanBadge>>;
  /** A person who only manages billing: only the Portal shows, and it opens Billing. */
  readonly billingOnly?: boolean;
  /**
   * A person whose org role is warehouse only (`isWarehouseOnlyRole` in @kitstak/auth): besides the
   * Portal, only the WMS and Crew can show, and only when the plan holds them.
   */
  readonly warehouseOnly?: boolean;
}

/** The apps a warehouse only person may open, besides the Portal (`WAREHOUSE_ONLY_APPS` in @kitstak/auth). */
const WAREHOUSE_ONLY_APP_IDS: readonly AppSwitcherAppId[] = ['wms', 'crew'];

/** One app tile in the popup. */
export interface SwitcherApp {
  readonly id: AppSwitcherAppId;
  /** "KitStak CRM": read out, and matched by the search box. */
  readonly name: string;
  /** "CRM": the words under the icon. */
  readonly label: string;
  readonly descriptor: string;
  readonly href: string;
  /** The app the person is in now. */
  readonly current: boolean;
}

interface AppMeta {
  readonly id: AppSwitcherAppId;
  readonly name: string;
  readonly label: string;
  readonly descriptor: string;
}

/** Portal first: it is home. Then the same order as the Portal home page. */
export const SWITCHER_APPS: readonly AppMeta[] = [
  { id: 'portal', name: 'KitStak Portal', label: 'Home', descriptor: 'Your apps, billing and organization' },
  { id: 'crm', name: 'KitStak CRM', label: 'CRM', descriptor: 'Pipelines, boards and automations' },
  { id: 'wms', name: 'KitStak WMS', label: 'WMS', descriptor: 'Receiving, inventory and shipping' },
  { id: 'projects', name: 'KitStak Projects', label: 'Projects', descriptor: 'Projects, programs and tasks' },
  { id: 'pulse', name: 'KitStak Pulse', label: 'Pulse', descriptor: 'Profit by job, client and service' },
  { id: 'crew', name: 'KitStak Crew', label: 'Crew', descriptor: 'People, shifts and the time clock' },
  {
    id: 'ledger',
    name: 'KitStak Ledger',
    label: 'Ledger',
    descriptor: 'Invoices, bills and month end close',
  },
];

/** The words for each app on a search row ("CRM"), Portal pages included. */
export const SWITCHER_APP_LABEL: Readonly<Record<AppSwitcherAppId, string>> = {
  portal: 'Portal',
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * True when the person can open the app. The app they are in always opens. Another app opens when
 * it is deployed here and the plan holds it: a `not_in_plan` badge, a `notInPlan` entry or an
 * `entitled` flag of false hides it. View only and payment due apps still open. A warehouse only
 * person never sees an app other than the Portal, the WMS and Crew.
 */
export function canOpenApp(id: AppSwitcherAppId, access: AppSwitcherAccess): boolean {
  if (id === access.current) return true;
  if (access.urls[id] === undefined) return false;
  if (id === 'portal') return true;
  if (access.billingOnly) return false;
  if (access.warehouseOnly && !WAREHOUSE_ONLY_APP_IDS.includes(id)) return false;
  if (access.planBadges?.[id] !== undefined) return access.planBadges[id] !== 'not_in_plan';
  if (access.notInPlan?.includes(id)) return false;
  return access.entitled?.[id] ?? true;
}

/** The tiles the popup shows, in order. Apps the person cannot open are left out entirely. */
export function switcherApps(access: AppSwitcherAccess): readonly SwitcherApp[] {
  const portal = trimSlash(access.urls.portal);
  return SWITCHER_APPS.filter((app) => canOpenApp(app.id, access)).map((app) => ({
    ...app,
    // A billing only person has one place in the Portal: Billing.
    href: app.id === 'portal' && access.billingOnly ? `${portal}/billing` : (access.urls[app.id] ?? '/'),
    current: app.id === access.current,
  }));
}

/** Text typed into the box, cleaned the same way the Portal search cleans it. */
export function cleanQuery(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/** Apps whose name, short label or descriptor has every typed word in it. Empty text matches none. */
export function matchApps(apps: readonly SwitcherApp[], raw: string): readonly SwitcherApp[] {
  const words = cleanQuery(raw).toLowerCase().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  return apps.filter((app) => {
    const text = `${app.name} ${app.label} ${app.descriptor} ${app.id}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Records are searched from the third character on, the same rule as the Portal home page. */
export const MIN_RECORD_QUERY_LENGTH = 3;

/** One record or page the Portal search found. `href` is absolute, or a Portal path. */
export interface SwitcherSearchResult {
  readonly id: string;
  readonly app: AppSwitcherAppId;
  readonly kind: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly href: string;
}

const APP_IDS = new Set<string>(SWITCHER_APPS.map((app) => app.id));

function isResult(value: unknown): value is SwitcherSearchResult {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === 'string' &&
    typeof row.app === 'string' &&
    APP_IDS.has(row.app) &&
    typeof row.kind === 'string' &&
    typeof row.title === 'string' &&
    (row.subtitle === null || row.subtitle === undefined || typeof row.subtitle === 'string') &&
    typeof row.href === 'string'
  );
}

/** What the box needs from the Portal answer. Rows of an app this package does not know are dropped. */
export interface SwitcherSearchAnswer {
  readonly ok: boolean;
  readonly results: readonly SwitcherSearchResult[];
  readonly error: string | null;
}

/** The sentence of a refusal: `error.message` in the API error contract, or the older plain string. */
function errorSentence(error: unknown): string | null {
  if (typeof error === 'string') return error || null;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message ? message : null;
}

/** Reads the JSON the Portal search endpoint answers with. null when it is not that shape. */
export function readSearchAnswer(body: unknown): SwitcherSearchAnswer | null {
  if (typeof body !== 'object' || body === null) return null;
  const answer = body as { ok?: unknown; results?: unknown; error?: unknown };
  if (typeof answer.ok !== 'boolean' || !Array.isArray(answer.results)) return null;
  // App rows come from the tiles here, not from the server: the server only knows the Portal's links.
  const results = answer.results
    .filter(isResult)
    .filter((row) => row.kind !== 'app' && row.kind !== 'question');
  return {
    ok: answer.ok,
    results: results.map((row) => ({ ...row, subtitle: row.subtitle ?? null })),
    error: errorSentence(answer.error),
  };
}

/**
 * Where a result goes. Records carry the address of their app; Portal pages carry a path, which is
 * read against the Portal. Anything that is not http(s) is refused and sends the person home.
 */
export function resultHref(href: string, portalUrl: string): string {
  const portal = trimSlash(portalUrl);
  try {
    const url = new URL(href, `${portal}/`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : `${portal}/`;
  } catch {
    return `${portal}/`;
  }
}
