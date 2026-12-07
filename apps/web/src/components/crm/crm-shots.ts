/**
 * Screenshot slots on /crm. Each is the running CRM with its demo data, light theme, WebP under
 * 200 KB in public/crm/shots. The hero is the Deals board shot the menus and the app tour use.
 * src/components/product/app-shot-files.test.ts checks every file is on disk with its size and alt.
 */
import type { AppShotSlot } from '../product/app-shot';
import { APP_SHOTS } from '../nav/app-shots';

const DEALS = APP_SHOTS.crm!;

export const CRM_SHOTS = {
  hero: {
    screen: 'Deals board',
    note: "This quarter's deals with stage, owner, value and forecast.",
    file: DEALS.src,
    width: DEALS.width,
    height: DEALS.height,
    alt: DEALS.alt,
  },
  boards: {
    screen: 'Accounts board',
    note: 'Your columns: industry, size, ARR, region, health and owner.',
    file: '/crm/shots/accounts.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak CRM Accounts board: each customer with industry, company size, ARR, region, health and account owner, with saved views across the top.',
  },
  sales: {
    screen: 'Pipeline',
    note: 'Open pipeline, weighted forecast, stage funnel and forecast by close month.',
    file: '/crm/shots/pipeline.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak CRM pipeline for the quarter: open pipeline, weighted forecast, won, win rate, average deal and deals at risk, a stage funnel from lead to negotiation, and a forecast by close month.',
  },
  automations: {
    screen: 'Automations',
    note: 'Every rule, the board it runs on, and how often it ran this month.',
    file: '/crm/shots/automations.webp',
    width: 1600,
    height: 920,
    alt: 'The KitStak CRM automations list: runs this month and per day, then six rules such as close date reminder and convert qualified leads to deals, each with its board, runs, failures and last run.',
  },
  dashboards: {
    screen: 'Sales dashboard',
    note: 'Pipeline, forecast, top performers and open deals per rep.',
    file: '/crm/shots/dashboard.webp',
    width: 1600,
    height: 1000,
    alt: 'A KitStak CRM sales dashboard: open pipeline, weighted forecast and closed won, pipeline by stage, top performers, leads by source and open deals per rep by week.',
  },
  work: {
    screen: 'My work',
    note: 'Everything assigned to you, by when it is due.',
    file: '/crm/shots/my-work.webp',
    width: 1600,
    height: 1000,
    alt: 'The KitStak CRM My work list: deals and activities grouped into past dates, this week and next week, each with its board, status and date.',
  },
  wmsLink: {
    screen: 'Account page',
    note: 'Deals, contacts and the WMS client, on the account.',
    file: '/crm/shots/account-wms.webp',
    width: 470,
    height: 560,
    alt: 'The side of a KitStak CRM account page: the linked deal, two contacts, and a Warehouse (WMS) card to link the account to its WMS client.',
  },
} as const satisfies Readonly<Record<string, AppShotSlot>>;
