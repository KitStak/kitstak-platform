import { ROUTES, availabilityLabel } from '../site-links';

export interface NavLink {
  readonly href: string;
  readonly label: string;
  readonly note?: string;
}

export interface ProductNav {
  readonly id: 'wms' | 'crm' | 'projects' | 'pulse' | 'crew' | 'ledger';
  readonly href: string;
  readonly name: string;
  readonly tag: string;
  readonly blurb: string;
  /** "Coming soon" while the product's app is not open yet. Null once it is. */
  readonly status: string | null;
  readonly links: readonly NavLink[];
}

/** The four apps that were open first. */
const CORE_NAV: readonly ProductNav[] = [
  {
    id: 'wms',
    href: ROUTES.wms,
    name: 'KitStak WMS',
    tag: 'WMS',
    blurb: 'Receiving, inventory and shipping, from the dock to the door.',
    status: availabilityLabel('wms'),
    links: [
      { href: `${ROUTES.wms}#inbound`, label: 'Receiving and putaway' },
      { href: `${ROUTES.wms}#inventory`, label: 'Locations and counts' },
      { href: `${ROUTES.wms}#outbound`, label: 'Pick, pack and ship' },
      { href: `${ROUTES.wms}#clients`, label: 'Clients and billing' },
    ],
  },
  {
    id: 'crm',
    href: ROUTES.crm,
    name: 'KitStak CRM',
    tag: 'CRM',
    blurb: 'Accounts, pipelines and follow-ups on boards your team shapes.',
    status: availabilityLabel('crm'),
    links: [
      { href: `${ROUTES.crm}#boards`, label: 'Boards and views' },
      { href: `${ROUTES.crm}#automations`, label: 'Automations' },
      { href: `${ROUTES.crm}#dashboards`, label: 'Dashboards' },
      { href: `${ROUTES.crm}#work`, label: 'Inbox and My Work' },
    ],
  },
  {
    id: 'projects',
    href: ROUTES.projects,
    name: 'KitStak Projects',
    tag: 'Projects',
    blurb: 'Plans, tasks and timelines tied to the deals and orders they are for.',
    status: availabilityLabel('projects'),
    links: [
      { href: `${ROUTES.projects}#tasks`, label: 'Tasks and quick add' },
      { href: `${ROUTES.projects}#views`, label: 'Board, timeline and workload' },
      { href: `${ROUTES.projects}#automations`, label: 'Automations' },
      { href: `${ROUTES.projects}#stack`, label: 'Linked to CRM and WMS' },
    ],
  },
  {
    id: 'pulse',
    href: ROUTES.pulse,
    name: 'KitStak Pulse',
    tag: 'Pulse',
    blurb: 'Profit by job, client and extra service, so you know which jobs make money.',
    status: availabilityLabel('pulse'),
    links: [
      { href: `${ROUTES.pulse}#profit`, label: 'Profit by job and client' },
      { href: `${ROUTES.pulse}#log`, label: 'Log work' },
      { href: `${ROUTES.pulse}#plan`, label: 'Quote vs actual' },
      { href: `${ROUTES.pulse}#risk`, label: 'Jobs at risk' },
    ],
  },
];

/** Deep links for a live app. None while it is coming soon: the visitor should land on the top. */
function liveLinks(status: string | null, links: readonly NavLink[]): readonly NavLink[] {
  return status === null ? links : [];
}

/**
 * Crew and Ledger. Both are live (since 2026-12-02), so they sit in PRODUCT_NAV with the others,
 * with deep links to sections of their pages (crew-content.ts and ledger-content.ts SECTIONS). If a
 * go-live switch is turned off, that app gets its own "Coming soon" row in the Products menu and
 * sits after the live apps in the drawer and the footer, with no deep links.
 */
const crewStatus = availabilityLabel('crew');
const ledgerStatus = availabilityLabel('ledger');
const ANNOUNCED_NAV: readonly ProductNav[] = [
  {
    id: 'crew',
    href: ROUTES.crew,
    name: 'KitStak Crew',
    tag: 'Crew',
    blurb: 'Shifts, a time clock and the labor plan for the floor.',
    status: crewStatus,
    links: liveLinks(crewStatus, [
      { href: `${ROUTES.crew}#shifts`, label: 'Shifts and schedule' },
      { href: `${ROUTES.crew}#clock`, label: 'Time clock' },
      { href: `${ROUTES.crew}#attendance`, label: 'Attendance' },
      { href: `${ROUTES.crew}#planning`, label: 'Labor plan' },
    ]),
  },
  {
    id: 'ledger',
    href: ROUTES.ledger,
    name: 'KitStak Ledger',
    tag: 'Ledger',
    blurb: 'Invoices, collections, bills and one month-end close.',
    status: ledgerStatus,
    links: liveLinks(ledgerStatus, [
      { href: `${ROUTES.ledger}#invoices`, label: 'Invoices' },
      { href: `${ROUTES.ledger}#collections`, label: 'Collections' },
      { href: `${ROUTES.ledger}#bills`, label: 'Vendor bills' },
      { href: `${ROUTES.ledger}#close`, label: 'Month-end close' },
    ]),
  },
];

/** Products shown in the header menu, the mobile drawer and the footer: every app you can start on. */
export const PRODUCT_NAV: readonly ProductNav[] = [
  ...CORE_NAV,
  ...ANNOUNCED_NAV.filter((product) => product.status === null),
];

/** Crew or Ledger while it is "Coming soon". Empty now that both are live. */
export const PLANNED_NAV: readonly ProductNav[] = ANNOUNCED_NAV.filter((product) => product.status !== null);

/** Top-level header links (the Products menu is rendered separately, before these). */
export const PRIMARY_NAV: readonly NavLink[] = [
  { href: ROUTES.platform, label: 'Platform' },
  { href: ROUTES.customers, label: 'Customers' },
  { href: ROUTES.docs, label: 'Docs' },
  { href: ROUTES.articles, label: 'Articles' },
  { href: ROUTES.pricing, label: 'Pricing' },
  { href: ROUTES.contact, label: 'Contact' },
];

/** Routes that light up the Products menu trigger. */
export const PRODUCT_PATHS: readonly string[] = [
  ROUTES.products,
  ROUTES.wms,
  ROUTES.crm,
  ROUTES.projects,
  ROUTES.pulse,
  ROUTES.crew,
  ROUTES.ledger,
];

/** True when `href` is the page at `pathname`. Links to a section (`#...`) are never "the page". */
export function isCurrentPath(pathname: string, href: string): boolean {
  if (href.includes('#')) return false;
  const path = href.split('?')[0] ?? '';
  if (path === '' || path === '/') return false;
  return pathname === path || pathname.startsWith(`${path}/`);
}
