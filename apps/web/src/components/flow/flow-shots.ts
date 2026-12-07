/**
 * The two screens in the home page's "one customer" section: the same account in CRM and on the
 * project it bought, from the running apps with the Northwind demo data. WebP under 200 KB in
 * public/home/shots. src/components/product/app-shot-files.test.ts checks both are on disk.
 */
import type { AppShotSlot } from '../product/app-shot';

export const FLOW_SHOTS = {
  crm: {
    screen: 'Account card in CRM',
    note: 'Industry, ARR, health, owner, contacts and every deal for Evergreen Manufacturing.',
    file: '/home/shots/crm-account.webp',
    width: 1276,
    height: 1352,
    alt: 'KitStak CRM account card for Evergreen Manufacturing with industry, ARR, region, health, contacts, deals and pipeline value.',
  },
  projects: {
    screen: 'The project in Projects',
    note: 'The won deal, its value, owner and contacts, shown on the project the deal started.',
    file: '/home/shots/project-account.webp',
    width: 2660,
    height: 1290,
    alt: 'KitStak Projects overview for Evergreen Manufacturing Sortation robots, showing the CRM deal as Won at $80,000 with its owner, contacts and the account’s other deals.',
  },
} satisfies Record<string, AppShotSlot>;
