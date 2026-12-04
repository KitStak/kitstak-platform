import type { AppId } from '../app-icon';
import { TEAM1 } from '../customers/team1-content';
import {
  HELP_LABEL,
  LINKS,
  ROUTES,
  START_NAME,
  WALKTHROUGH_LABEL,
  getStartedHref,
  isAppLive,
} from '../site-links';
import type { ProductId } from '../site-links';
import { APP_SHOTS } from './app-shots';
import type { ShotImage } from './app-shots';
import { PRODUCT_NAV } from './nav-data';

/**
 * The header's menus: the utility bar, the mega menus under the main bar and the mobile drawer all
 * read this one file, so a link added here shows up everywhere it should.
 *
 * Two shapes of mega menu:
 *   - `rail`: a list down the left (Products, Solutions). Pointing at an item swaps the pane on the
 *     right: its overview, its links in groups, and a screenshot or story card.
 *   - `columns`: headed link columns with a feature card on the right (Customers, Resources).
 */

export interface MenuLink {
  readonly href: string;
  readonly label: string;
  /** One short line under the label. */
  readonly note?: string;
  /** Opens another site or app (sign-up, the apps), so it is a plain <a>. */
  readonly external?: boolean;
}

export interface MenuGroup {
  readonly heading: string;
  readonly links: readonly MenuLink[];
}

/** The card on the right of a pane: a real screen, or a story. */
export interface MenuFeature {
  readonly eyebrow: string;
  readonly title: string;
  readonly body?: string;
  readonly href: string;
  readonly cta: string;
  readonly external?: boolean;
  readonly image?: ShotImage | null;
  /** A small print line that must travel with the card (the Team 1 disclosure). */
  readonly fineprint?: string;
}

export interface RailItem {
  readonly id: string;
  readonly label: string;
  readonly note: string;
  /** The app icon beside the label. `stack` draws the KitStak mark. */
  readonly icon: AppId | 'stack' | null;
  readonly href: string;
  readonly external?: boolean;
  readonly overview: { readonly title: string; readonly body: string; readonly cta: string };
  readonly groups: readonly MenuGroup[];
  readonly feature: MenuFeature;
}

interface MenuBase {
  readonly id: string;
  readonly label: string;
  /** Pages that light up this menu's trigger. */
  readonly paths: readonly string[];
  /** The strip along the bottom of the panel. */
  readonly footer: readonly MenuLink[];
}

export interface RailMenu extends MenuBase {
  readonly kind: 'rail';
  readonly railHeading: string;
  readonly rail: readonly RailItem[];
}

export interface ColumnsMenu extends MenuBase {
  readonly kind: 'columns';
  readonly groups: readonly MenuGroup[];
  readonly feature: MenuFeature;
}

export type MegaMenu = RailMenu | ColumnsMenu;

/** A short line for each deep link in the Products menu, keyed by its href. */
const LINK_NOTES: Readonly<Record<string, string>> = {
  [`${ROUTES.wms}#inbound`]: 'Check in POs and send stock to a home.',
  [`${ROUTES.wms}#inventory`]: 'Bins, lots and cycle counts that stay right.',
  [`${ROUTES.wms}#outbound`]: 'Waves, packing stations and labels.',
  [`${ROUTES.wms}#clients`]: 'Bill 3PL clients for every touch.',
  [`${ROUTES.crm}#boards`]: 'Pipelines and lists shaped by your team.',
  [`${ROUTES.crm}#automations`]: 'Follow-ups that run themselves.',
  [`${ROUTES.crm}#dashboards`]: 'Forecast, funnel and activity at a glance.',
  [`${ROUTES.crm}#work`]: 'Everything waiting on you, in one place.',
  [`${ROUTES.projects}#tasks`]: 'Type a line, get a task with a date and owner.',
  [`${ROUTES.projects}#views`]: 'The same work as a board, a timeline or a load.',
  [`${ROUTES.projects}#automations`]: 'Rules that move work along for you.',
  [`${ROUTES.projects}#stack`]: 'Projects that know the deal and the order.',
  [`${ROUTES.pulse}#profit`]: 'Margin on every job, client and service.',
  [`${ROUTES.pulse}#log`]: 'Hours and extras logged where work happens.',
  [`${ROUTES.pulse}#plan`]: 'See where a job drifts from the quote.',
  [`${ROUTES.pulse}#risk`]: 'The jobs losing money, flagged early.',
  [`${ROUTES.crew}#shifts`]: 'Build the week by site and area.',
  [`${ROUTES.crew}#clock`]: 'A kiosk for badges and PINs at the door.',
  [`${ROUTES.crew}#attendance`]: 'Who is here, late or out today.',
  [`${ROUTES.crew}#planning`]: 'Heads needed against heads booked.',
  [`${ROUTES.ledger}#invoices`]: 'Bill lines straight from the WMS.',
  [`${ROUTES.ledger}#collections`]: 'Aging, reminders and promises to pay.',
  [`${ROUTES.ledger}#bills`]: 'Approve and pay what you owe.',
  [`${ROUTES.ledger}#close`]: 'One checklist to lock the month.',
};

/** The short line under each app in the rail, where the full blurb would not fit. */
const APP_NOTE: Readonly<Record<AppId, string>> = {
  wms: 'Receiving to shipping',
  crm: 'Accounts, pipeline and follow-ups',
  projects: 'Plans, tasks and timelines',
  pulse: 'Profit by job and client',
  crew: 'Shifts and the time clock',
  ledger: 'Invoices, bills and the close',
};

/** Which part of the business each app runs, shown as the pane title. */
const APP_TITLE: Readonly<Record<AppId, string>> = {
  wms: 'Run the warehouse floor',
  crm: 'Run your customers and pipeline',
  projects: 'Run the work behind every deal',
  pulse: 'See the profit on every job',
  crew: 'Run the people on the floor',
  ledger: 'Run the money in and out',
};

function startFor(id: AppId): MenuLink {
  return isAppLive(id)
    ? { href: getStartedHref(id as ProductId), label: `Start with ${START_NAME[id]}` }
    : { href: `${ROUTES.contact}?topic=notify&product=${id}`, label: "Tell me when it's ready" };
}

const PRODUCT_RAIL: readonly RailItem[] = [
  {
    id: 'stack',
    label: 'The KitStak platform',
    note: 'Every app on one database',
    icon: 'stack',
    href: ROUTES.products,
    overview: {
      title: 'One stack for the whole operation',
      body: 'The deal your team closes is the order your floor picks, the project that delivers it and the job you see the profit on. One sign-in, one customer list.',
      cta: 'Compare all products',
    },
    groups: [
      {
        heading: 'The platform',
        links: [
          {
            href: ROUTES.platform,
            label: 'How the apps connect',
            note: 'Follow one order across the stack.',
          },
          { href: ROUTES.products, label: 'Compare products', note: 'What each app does, side by side.' },
          { href: ROUTES.bundle, label: 'Bundle and save', note: 'License two or more for less.' },
        ],
      },
      {
        heading: 'Built in',
        links: [
          { href: ROUTES.security, label: 'Security', note: 'How your data is kept safe.' },
          {
            href: `${ROUTES.docs}/getting-started`,
            label: 'One sign-in',
            note: 'Switch apps without signing in again.',
          },
          { href: ROUTES.pricing, label: 'Simple pricing', note: 'Per app, per seat, monthly or yearly.' },
        ],
      },
    ],
    feature: {
      eyebrow: 'The Portal',
      title: 'Every app, one front door',
      body: 'Sign in once and move between the CRM, WMS, Projects, Pulse, Crew and Ledger.',
      href: ROUTES.products,
      cta: 'See the whole stack',
      image: APP_SHOTS.portal,
    },
  },
  ...PRODUCT_NAV.map((product): RailItem => {
    const start = startFor(product.id);
    return {
      id: product.id,
      label: product.name,
      note: product.status ?? APP_NOTE[product.id],
      icon: product.id,
      href: product.href,
      overview: { title: APP_TITLE[product.id], body: product.blurb, cta: `Explore ${product.name}` },
      groups: [
        {
          heading: 'Capabilities',
          links: product.links.map((link) => ({ ...link, note: LINK_NOTES[link.href] })),
        },
      ],
      feature: {
        eyebrow: `${product.tag} with sample data`,
        title: APP_SHOTS[product.id]?.caption ?? product.name,
        href: start.href,
        cta: start.label,
        image: APP_SHOTS[product.id],
      },
    };
  }),
];

/** The stacks the Solutions menu suggests, opened in the wizard with the business already picked. */
function solutionHref(business: string, stack: readonly ProductId[]): string {
  const href = getStartedHref([...stack]);
  return `${href}${href.includes('?') ? '&' : '?'}business=${business}`;
}

const SOLUTION_RAIL: readonly RailItem[] = [
  {
    id: '3pl',
    label: '3PL warehouses',
    note: 'You store and ship for other companies',
    icon: 'wms',
    href: solutionHref('3pl', ['wms', 'pulse', 'ledger']),
    overview: {
      title: 'Bill every client for every touch',
      body: 'Run many clients on one floor, charge for storage, picks and extra services, and see which clients actually make money.',
      cta: 'Set up a 3PL stack',
    },
    groups: [
      {
        heading: 'The stack',
        links: [
          { href: ROUTES.wms, label: 'KitStak WMS', note: 'Clients, inventory and outbound.' },
          { href: ROUTES.pulse, label: 'KitStak Pulse', note: 'Profit by client and service.' },
          { href: ROUTES.ledger, label: 'KitStak Ledger', note: 'Invoices built from the floor.' },
        ],
      },
      {
        heading: 'Read more',
        links: [
          {
            href: `${ROUTES.articles}/3pl-billing-guide`,
            label: '3PL billing guide',
            note: 'How to charge for storage and picks.',
          },
          { href: `${ROUTES.wms}#clients`, label: 'Client billing', note: 'Rates per client, per touch.' },
        ],
      },
    ],
    feature: {
      eyebrow: 'Customer story',
      title: `${TEAM1.name}: ${TEAM1.industry.toLowerCase()}`,
      body: `"${TEAM1.shortQuote}"`,
      href: ROUTES.team1,
      cta: 'Read the story',
      fineprint: TEAM1.disclosure,
    },
  },
  {
    id: 'brand',
    label: 'Brands and e-commerce',
    note: 'You sell your own products',
    icon: 'crm',
    href: solutionHref('brand', ['wms', 'crm', 'ledger']),
    overview: {
      title: 'From the order to the doorstep',
      body: 'Keep stock right across locations, ship fast from your own floor and keep wholesale accounts and follow-ups in the same place.',
      cta: 'Set up a brand stack',
    },
    groups: [
      {
        heading: 'The stack',
        links: [
          { href: ROUTES.wms, label: 'KitStak WMS', note: 'Receive, count, pick and ship.' },
          { href: ROUTES.crm, label: 'KitStak CRM', note: 'Wholesale accounts and deals.' },
          { href: ROUTES.ledger, label: 'KitStak Ledger', note: 'Invoices, bills and the close.' },
        ],
      },
      {
        heading: 'Read more',
        links: [
          {
            href: `${ROUTES.articles}/cycle-counting`,
            label: 'Cycle counts',
            note: 'Count without closing the doors.',
          },
          {
            href: `${ROUTES.articles}/warehouse-location-codes`,
            label: 'Location codes',
            note: 'A naming system pickers can read.',
          },
        ],
      },
    ],
    feature: {
      eyebrow: 'WMS with sample data',
      title: APP_SHOTS.wms?.caption ?? 'KitStak WMS',
      href: ROUTES.wms,
      cta: 'Explore KitStak WMS',
      image: APP_SHOTS.wms,
    },
  },
  {
    id: 'distributor',
    label: 'Distributors and wholesale',
    note: 'You buy, stock and resell',
    icon: 'ledger',
    href: solutionHref('distributor', ['crm', 'wms', 'ledger']),
    overview: {
      title: 'Sell it, stock it, bill it',
      body: 'Work accounts and quotes in the CRM, keep the shelves right in the WMS and get paid on time with Ledger.',
      cta: 'Set up a distributor stack',
    },
    groups: [
      {
        heading: 'The stack',
        links: [
          { href: ROUTES.crm, label: 'KitStak CRM', note: 'Accounts, pipeline and renewals.' },
          { href: ROUTES.wms, label: 'KitStak WMS', note: 'Receiving through shipping.' },
          { href: ROUTES.ledger, label: 'KitStak Ledger', note: 'Collections and vendor bills.' },
        ],
      },
      {
        heading: 'Read more',
        links: [
          {
            href: `${ROUTES.articles}/one-stack-vs-many-tools`,
            label: 'One stack or five tools',
            note: 'What disconnected software costs.',
          },
          {
            href: `${ROUTES.ledger}#collections`,
            label: 'Collections',
            note: 'Aging and reminders that go out.',
          },
        ],
      },
    ],
    feature: {
      eyebrow: 'Ledger with sample data',
      title: APP_SHOTS.ledger?.caption ?? 'KitStak Ledger',
      href: ROUTES.ledger,
      cta: 'Explore KitStak Ledger',
      image: APP_SHOTS.ledger,
    },
  },
  {
    id: 'services',
    label: 'Project and service teams',
    note: 'You deliver work, not just boxes',
    icon: 'projects',
    href: solutionHref('other', ['crm', 'projects', 'pulse']),
    overview: {
      title: 'Win the work, deliver it, know it paid',
      body: 'Deals turn into projects with their tasks, and Pulse shows what each job earned against what it was quoted.',
      cta: 'Set up a services stack',
    },
    groups: [
      {
        heading: 'The stack',
        links: [
          { href: ROUTES.crm, label: 'KitStak CRM', note: 'Leads, deals and onboarding.' },
          { href: ROUTES.projects, label: 'KitStak Projects', note: 'Plans, tasks and timelines.' },
          { href: ROUTES.pulse, label: 'KitStak Pulse', note: 'Quote against actual.' },
        ],
      },
      {
        heading: 'Read more',
        links: [
          {
            href: `${ROUTES.articles}/profit-by-job`,
            label: 'Profit by job',
            note: 'Why your P&L hides losing work.',
          },
          {
            href: `${ROUTES.articles}/moving-off-monday-com`,
            label: 'Moving off monday.com',
            note: 'A checklist from a real move.',
          },
        ],
      },
    ],
    feature: {
      eyebrow: 'Projects with sample data',
      title: APP_SHOTS.projects?.caption ?? 'KitStak Projects',
      href: ROUTES.projects,
      cta: 'Explore KitStak Projects',
      image: APP_SHOTS.projects,
    },
  },
  {
    id: 'teams',
    label: 'By team',
    note: 'Sales, floor, finance and owners',
    icon: null,
    href: ROUTES.products,
    overview: {
      title: 'Every team on the same records',
      body: 'Each team gets the app built for its work, and every app reads the same customers, orders and jobs.',
      cta: 'Compare all products',
    },
    groups: [
      {
        heading: 'Front office',
        links: [
          { href: ROUTES.crm, label: 'Sales and account teams', note: 'KitStak CRM' },
          { href: ROUTES.projects, label: 'Project managers', note: 'KitStak Projects' },
          { href: ROUTES.ledger, label: 'Finance and bookkeeping', note: 'KitStak Ledger' },
        ],
      },
      {
        heading: 'Operations',
        links: [
          { href: ROUTES.wms, label: 'Warehouse and fulfillment', note: 'KitStak WMS' },
          { href: ROUTES.crew, label: 'Floor managers and HR', note: 'KitStak Crew' },
          { href: ROUTES.pulse, label: 'Owners and GMs', note: 'KitStak Pulse' },
        ],
      },
    ],
    feature: {
      eyebrow: 'Crew with sample data',
      title: APP_SHOTS.crew?.caption ?? 'KitStak Crew',
      href: ROUTES.crew,
      cta: 'Explore KitStak Crew',
      image: APP_SHOTS.crew,
    },
  },
];

/** The article the Resources menu features. src/components/nav/menus.test.ts checks it exists. */
export const FEATURED_ARTICLE = {
  slug: 'one-stack-vs-many-tools',
  title: 'One stack or five tools: what disconnected ops software really costs',
} as const;

export const MEGA_MENUS: readonly MegaMenu[] = [
  {
    kind: 'rail',
    id: 'products',
    label: 'Products',
    railHeading: 'Products',
    rail: PRODUCT_RAIL,
    paths: [ROUTES.products, ...PRODUCT_NAV.map((p) => p.href)],
    footer: [
      { href: ROUTES.products, label: 'Compare all products' },
      { href: ROUTES.pricing, label: 'Pricing' },
      { href: ROUTES.getStarted, label: HELP_LABEL },
      { href: ROUTES.demo, label: WALKTHROUGH_LABEL },
    ],
  },
  {
    kind: 'rail',
    id: 'solutions',
    label: 'Solutions',
    railHeading: 'By business',
    rail: SOLUTION_RAIL,
    paths: [],
    footer: [
      { href: ROUTES.getStarted, label: `${HELP_LABEL}: five questions, one stack` },
      { href: ROUTES.customers, label: 'Customer stories' },
    ],
  },
  {
    kind: 'columns',
    id: 'customers',
    label: 'Customers',
    paths: [ROUTES.customers],
    groups: [
      {
        heading: 'Stories',
        links: [
          { href: ROUTES.customers, label: 'All customers', note: 'Who runs on KitStak and why.' },
          { href: ROUTES.team1, label: TEAM1.name, note: `${TEAM1.industry}.` },
        ],
      },
      {
        heading: 'Switching',
        links: [
          {
            href: `${ROUTES.articles}/moving-off-monday-com`,
            label: 'Moving off monday.com',
            note: 'A checklist from a real move.',
          },
          { href: ROUTES.founder, label: 'Talk to the founder', note: 'Ask how a move would go for you.' },
        ],
      },
    ],
    feature: {
      eyebrow: 'Customer story',
      title: `"${TEAM1.shortQuote}"`,
      body: `${TEAM1.person.name}, ${TEAM1.person.title}`,
      href: ROUTES.team1,
      cta: 'Read the Team 1 story',
      fineprint: TEAM1.disclosure,
    },
    footer: [{ href: ROUTES.customers, label: 'See every customer story' }],
  },
  {
    kind: 'columns',
    id: 'resources',
    label: 'Resources',
    paths: [ROUTES.docs, ROUTES.articles, ROUTES.security],
    groups: [
      {
        heading: 'Learn',
        links: [
          { href: ROUTES.docs, label: 'Docs', note: 'How every app works, step by step.' },
          {
            href: `${ROUTES.docs}/getting-started`,
            label: 'Getting started',
            note: 'Sign up, invite people, pick a plan.',
          },
          { href: ROUTES.articles, label: 'Articles', note: 'Warehouse, 3PL and profit guides.' },
        ],
      },
      {
        heading: 'Plan',
        links: [
          { href: ROUTES.getStarted, label: HELP_LABEL, note: 'Five questions to the right stack.' },
          { href: ROUTES.calculator, label: 'Price calculator', note: 'Your price, before you start.' },
          { href: ROUTES.products, label: 'Compare products', note: 'Every app side by side.' },
        ],
      },
      {
        heading: 'Trust and help',
        links: [
          { href: ROUTES.security, label: 'Security', note: 'How your data is kept safe.' },
          {
            href: `${ROUTES.docs}/getting-started/get-help`,
            label: 'Get help',
            note: 'Where to ask and what to send.',
          },
          { href: ROUTES.contact, label: 'Contact us', note: 'Sales, support or anything else.' },
        ],
      },
    ],
    feature: {
      eyebrow: 'Article',
      title: FEATURED_ARTICLE.title,
      href: `${ROUTES.articles}/${FEATURED_ARTICLE.slug}`,
      cta: 'Read the article',
    },
    footer: [
      { href: ROUTES.articles, label: 'All articles' },
      { href: ROUTES.docs, label: 'All docs' },
    ],
  },
];

/** Plain links after the mega menus in the main bar. */
export const MAIN_LINKS: readonly MenuLink[] = [{ href: ROUTES.pricing, label: 'Pricing' }];

/** The thin bar above the main bar. */
export const UTILITY_LINKS: readonly MenuLink[] = [
  { href: ROUTES.contact, label: 'Contact sales' },
  { href: ROUTES.docs, label: 'Docs' },
  { href: `${ROUTES.docs}/getting-started/get-help`, label: 'Support' },
];

/** The news line at the left of the utility bar. */
export const UTILITY_NEWS: MenuLink = {
  href: ROUTES.products,
  label: 'Crew and Ledger are live: run the floor and the money on the same stack.',
};

export interface SignInApp {
  readonly id: AppId | 'portal';
  readonly label: string;
  readonly href: string;
}

/** The "Sign in" dropdown: the Portal first, then each app's own door. */
export const SIGN_IN_APPS: readonly SignInApp[] = [
  { id: 'portal', label: 'KitStak Portal', href: LINKS.portal },
  ...PRODUCT_NAV.map((p) => ({ id: p.id, label: p.name, href: LINKS[p.id] })),
];
