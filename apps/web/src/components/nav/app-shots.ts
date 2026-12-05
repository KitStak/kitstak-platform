import type { AppId } from '../app-icon';

/**
 * One real screen per app, for the Products and Solutions menus and the home page app tour.
 * Each is the running app with its demo data (deploy/dev/db-setup.sh), light theme, 16:10, WebP
 * under 200 KB. src/components/nav/menus.test.ts checks each file is on disk with its size and alt.
 */
export interface ShotImage {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
  /** One line on what the screen shows. */
  readonly caption: string;
}

export const APP_SHOTS: Readonly<Record<AppId | 'portal', ShotImage | null>> = {
  portal: {
    src: '/shots/portal.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak Portal home: a greeting, one search box across every app, quick links, and a launcher for the CRM, WMS, Projects, Pulse, Crew and Ledger.',
    caption: 'Every app from one home screen',
  },
  wms: {
    src: '/shots/wms.webp',
    width: 1600,
    height: 1000,
    alt: "The KitStak WMS dashboard: progress for today's shift, open orders by status and age, and open orders by channel, client, carrier and country.",
    caption: "Today's shift and open orders",
  },
  crm: {
    src: '/shots/crm.webp',
    width: 1600,
    height: 1000,
    alt: "The KitStak CRM Deals board: this quarter's deals with stage, owner, deal value, close probability, forecast value and expected close date.",
    caption: 'Every deal, stage and forecast on one board',
  },
  projects: {
    src: '/shots/projects.webp',
    width: 1600,
    height: 1000,
    alt: 'A KitStak Projects board for a pick-assist robot rollout: tasks in To do, In progress, In review and Done, with labels, owners and due dates.',
    caption: 'Tasks tied to the deal they deliver',
  },
  pulse: {
    src: '/pulse/shots/home-desktop-light-1200.webp',
    width: 1200,
    height: 771,
    alt: 'KitStak Pulse home: what the jobs made this month and the margin, tiles for revenue, cost, profit, margin and labor, and the jobs that need you, worst first.',
    caption: 'Profit this month and the jobs that need you',
  },
  crew: {
    src: '/shots/crew.webp',
    width: 1600,
    height: 1000,
    alt: "The KitStak Crew weekly schedule for one site: shifts across the week with how many spots are filled, a labor plan warning, and each person's shifts.",
    caption: 'The week by site, with open shifts',
  },
  ledger: {
    src: '/ledger/shots/hero.webp',
    width: 1600,
    height: 1000,
    alt: 'KitStak Ledger home: what customers owe and what is past due by age, cash in checking and on the card, and the list of what needs you.',
    caption: 'What you are owed and what is due',
  },
};
