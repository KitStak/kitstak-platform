import type { SearchApp, SearchResult } from './types';

/**
 * A screen inside an app (or the Portal) that the box can jump to: "Pulse › Profit".
 *
 * `gates` names what a person needs to see the screen, in the app's own words (a Ledger right, a
 * WMS permission key, a short word for the others). Any one of them is enough. No gates: everyone
 * who can open the app sees it. The server works out which gates a person holds, with the app's own
 * access rules, so a page never shows here that the app would refuse.
 */
export interface AppPage {
  readonly app: SearchApp;
  readonly title: string;
  /** Path inside the app. For the CRM it comes after the organization's slug. */
  readonly path: string;
  readonly keywords?: readonly string[];
  readonly gates?: readonly string[];
}

/** Pulse: `office` is every role but supervisor; `money` also needs to see money; `log` may log work. */
const PULSE_PAGES: readonly AppPage[] = [
  { app: 'pulse', title: 'Jobs', path: '/jobs', keywords: ['job list', 'kitting jobs'] },
  {
    app: 'pulse',
    title: 'Jobs at risk',
    path: '/jobs?tab=open&risk=losing,at_risk',
    keywords: ['losing money', 'attention'],
  },
  {
    app: 'pulse',
    title: 'New job',
    path: '/jobs/new',
    keywords: ['add job', 'create job', 'quote'],
    gates: ['manage'],
  },
  {
    app: 'pulse',
    title: 'Log work',
    path: '/log',
    keywords: ['daily log', 'units', 'hours', 'production'],
    gates: ['log'],
  },
  {
    app: 'pulse',
    title: 'Profit',
    path: '/profit',
    keywords: ['margin', 'profitability', 'money'],
    gates: ['money'],
  },
  {
    app: 'pulse',
    title: 'Profit by client',
    path: '/profit?by=client',
    keywords: ['margin', 'customers'],
    gates: ['money'],
  },
  {
    app: 'pulse',
    title: 'Overhead',
    path: '/overhead',
    keywords: ['fixed costs', 'company costs', 'rent', 'repeating costs'],
    gates: ['money'],
  },
  { app: 'pulse', title: 'Labor', path: '/labor', keywords: ['hours', 'crew', 'productivity'] },
  { app: 'pulse', title: 'Alerts', path: '/alerts', keywords: ['warnings', 'notifications'] },
  { app: 'pulse', title: 'Reports', path: '/reports', gates: ['office'] },
  { app: 'pulse', title: 'Target pace', path: '/target-pace', keywords: ['units per hour', 'uph'] },
  { app: 'pulse', title: 'Calculator', path: '/calculator', keywords: ['quote', 'price'], gates: ['office'] },
  { app: 'pulse', title: 'Goals', path: '/goals', gates: ['office'] },
  { app: 'pulse', title: 'Import and export', path: '/import', keywords: ['spreadsheet', 'csv', 'upload'] },
  {
    app: 'pulse',
    title: 'Settings',
    path: '/settings',
    keywords: ['job types', 'sites', 'rates'],
    gates: ['office'],
  },
];

/** Ledger: the gates are Ledger rights (packages/ledger-bridge/src/rights.ts). */
const LEDGER_PAGES: readonly AppPage[] = [
  {
    app: 'ledger',
    title: 'Invoices',
    path: '/invoices',
    keywords: ['billing', 'receivables', 'ar'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Collections',
    path: '/collections',
    keywords: ['overdue', 'past due', 'owed'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Bills',
    path: '/bills',
    keywords: ['payables', 'ap', 'vendors'],
    gates: ['ap:queue', 'bill:approve'],
  },
  {
    app: 'ledger',
    title: 'Recurring bills',
    path: '/bills/recurring',
    keywords: ['rent', 'repeating bills', 'monthly'],
    gates: ['ap:queue', 'bill:approve'],
  },
  {
    app: 'ledger',
    title: 'Expenses',
    path: '/expenses',
    keywords: ['receipts', 'reimburse'],
    gates: ['expense:submit', 'expense:approve', 'ap:read'],
  },
  { app: 'ledger', title: 'Bank', path: '/bank', keywords: ['reconcile', 'accounts'], gates: ['money:read'] },
  { app: 'ledger', title: 'Close', path: '/close', keywords: ['month end', 'period'], gates: ['money:read'] },
  { app: 'ledger', title: 'Customers', path: '/customers', gates: ['money:read'] },
  { app: 'ledger', title: 'Vendors', path: '/vendors', keywords: ['suppliers'], gates: ['ap:read'] },
  {
    app: 'ledger',
    title: 'Payments',
    path: '/payments',
    keywords: ['received', 'deposits'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Journal',
    path: '/journal',
    keywords: ['entries', 'general ledger'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Reports',
    path: '/reports',
    keywords: ['aging', 'profit and loss', 'balance sheet'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Overhead report',
    path: '/reports/overhead',
    keywords: ['fixed costs', 'company costs', 'rent', 'salaries'],
    gates: ['money:read'],
  },
  {
    app: 'ledger',
    title: 'Import and export',
    path: '/import',
    keywords: ['spreadsheet', 'csv'],
    gates: ['import:run', 'export:run'],
  },
  { app: 'ledger', title: 'Settings', path: '/settings', gates: ['money:read'] },
];

/** Crew: `desk` is supervisor and up, `admin` is admin and up, `plan` is lead and up. */
const CREW_PAGES: readonly AppPage[] = [
  { app: 'crew', title: 'Today', path: '/today', keywords: ['who is in', 'attendance today'] },
  { app: 'crew', title: 'Schedule', path: '/schedule', keywords: ['shifts', 'roster', 'week'] },
  { app: 'crew', title: 'Time', path: '/time', keywords: ['time clock', 'timesheets', 'hours', 'punches'] },
  {
    app: 'crew',
    title: 'People',
    path: '/people',
    keywords: ['staff', 'employees', 'temps'],
    gates: ['desk'],
  },
  {
    app: 'crew',
    title: 'Attendance',
    path: '/attendance',
    keywords: ['absent', 'late', 'points'],
    gates: ['desk'],
  },
  { app: 'crew', title: 'Plan', path: '/plan', keywords: ['headcount', 'staffing'], gates: ['plan'] },
  {
    app: 'crew',
    title: 'Time off',
    path: '/time-off',
    keywords: ['vacation', 'pto', 'requests'],
    gates: ['desk'],
  },
  {
    app: 'crew',
    title: 'Skills',
    path: '/skills',
    keywords: ['training', 'certifications'],
    gates: ['all-crew'],
  },
  {
    app: 'crew',
    title: 'Import and export',
    path: '/import',
    keywords: ['spreadsheet', 'csv'],
    gates: ['desk'],
  },
  { app: 'crew', title: 'Settings', path: '/settings', gates: ['admin'] },
];

/** Projects: `programs` when the organization runs programs. */
const PROJECTS_PAGES: readonly AppPage[] = [
  { app: 'projects', title: 'My work', path: '/my-work', keywords: ['my tasks', 'assigned', 'todo'] },
  { app: 'projects', title: 'Inbox', path: '/inbox', keywords: ['notifications', 'mentions'] },
  { app: 'projects', title: 'Projects', path: '/projects', keywords: ['all projects'] },
  {
    app: 'projects',
    title: 'Programs',
    path: '/programs',
    keywords: ['recurring', 'builds'],
    gates: ['programs'],
  },
  {
    app: 'projects',
    title: 'Floor today',
    path: '/programs/today',
    keywords: ['builds today', 'output'],
    gates: ['programs'],
  },
  { app: 'projects', title: 'Goals', path: '/goals', keywords: ['objectives', 'okr'] },
  { app: 'projects', title: 'Dashboards', path: '/dashboards', keywords: ['charts', 'reports'] },
  { app: 'projects', title: 'Automations', path: '/automations', keywords: ['rules'] },
  { app: 'projects', title: 'Templates', path: '/templates' },
  { app: 'projects', title: 'Forms', path: '/forms', keywords: ['intake', 'requests'] },
  { app: 'projects', title: 'Settings', path: '/settings' },
];

/** CRM: paths come after `/<organization slug>`. `deals` when a deals board exists; `admin` for owners and admins. */
const CRM_PAGES: readonly AppPage[] = [
  { app: 'crm', title: 'My work', path: '/my-work', keywords: ['assigned', 'todo'] },
  { app: 'crm', title: 'Inbox', path: '/inbox', keywords: ['notifications', 'mentions'] },
  {
    app: 'crm',
    title: 'Pipeline',
    path: '/crm/pipeline',
    keywords: ['deals', 'sales', 'forecast'],
    gates: ['deals'],
  },
  {
    app: 'crm',
    title: 'Accounts',
    path: '/crm/accounts',
    keywords: ['customers', 'companies'],
    gates: ['member'],
  },
  { app: 'crm', title: 'Contacts', path: '/crm/contacts', keywords: ['people'], gates: ['member'] },
  { app: 'crm', title: 'Duplicates', path: '/crm/duplicates', keywords: ['merge'], gates: ['member'] },
  {
    app: 'crm',
    title: 'Dashboards',
    path: '/dashboards',
    keywords: ['charts', 'reports'],
    gates: ['member'],
  },
  { app: 'crm', title: 'Automations', path: '/automations', keywords: ['rules'], gates: ['member'] },
  { app: 'crm', title: 'Import', path: '/import', keywords: ['spreadsheet', 'csv'], gates: ['member'] },
  { app: 'crm', title: 'Trash', path: '/trash', keywords: ['deleted', 'restore'], gates: ['member'] },
  {
    app: 'crm',
    title: 'Settings',
    path: '/admin',
    keywords: ['members', 'teams', 'permissions'],
    gates: ['admin'],
  },
];

/** WMS: the gates are WMS permission keys (apps/wms/src/config/nav-config.ts). */
const WMS_PAGES: readonly AppPage[] = [
  {
    app: 'wms',
    title: 'Shipment orders',
    path: '/orders',
    keywords: ['outbound', 'sales orders'],
    gates: ['fulfillment.shipment_orders.view'],
  },
  {
    app: 'wms',
    title: 'Shipped and canceled orders',
    path: '/orders/shipped',
    gates: ['fulfillment.shipment_orders.view'],
  },
  {
    app: 'wms',
    title: 'Return orders',
    path: '/orders/returns',
    keywords: ['rma', 'returns'],
    gates: ['inventory.return_orders.view'],
  },
  {
    app: 'wms',
    title: 'Job management',
    path: '/jobs',
    keywords: ['waves', 'picking'],
    gates: ['fulfillment.job_management.view'],
  },
  {
    app: 'wms',
    title: 'Packing station',
    path: '/packing-station',
    keywords: ['pack'],
    gates: ['fulfillment.packing_station.view'],
  },
  {
    app: 'wms',
    title: 'Purchase orders',
    path: '/receiving',
    keywords: ['receiving', 'inbound', 'po'],
    gates: ['inventory.purchase_orders.view'],
  },
  {
    app: 'wms',
    title: 'Work orders',
    path: '/work-orders',
    keywords: ['kitting', 'assembly'],
    gates: ['inventory.work_orders.view'],
  },
  {
    app: 'wms',
    title: 'Total inventory',
    path: '/inventory',
    keywords: ['stock', 'on hand'],
    gates: ['inventory.total_inventory.view'],
  },
  {
    app: 'wms',
    title: 'Inventory by location',
    path: '/inventory/by-location',
    keywords: ['stock', 'bins'],
    gates: ['inventory.inventory_by_location.view'],
  },
  {
    app: 'wms',
    title: 'Kit inventory',
    path: '/inventory/kits',
    keywords: ['kits', 'stock'],
    gates: ['reports.kit_inventory.view'],
  },
  {
    app: 'wms',
    title: 'Count plans',
    path: '/counts',
    keywords: ['cycle count'],
    gates: ['inventory.count_plans.view'],
  },
  {
    app: 'wms',
    title: 'Products',
    path: '/products',
    keywords: ['skus', 'catalog', 'items'],
    gates: ['settings.products.view'],
  },
  {
    app: 'wms',
    title: 'Clients',
    path: '/clients',
    keywords: ['3pl customers'],
    gates: ['settings.clients.view'],
  },
];

/** Portal: `billing` for whoever can see the plan, `invite` for owners and admins. */
const PORTAL_PAGES: readonly AppPage[] = [
  {
    app: 'portal',
    title: 'Plan and billing',
    path: '/billing',
    keywords: ['subscription', 'payment', 'invoices', 'add app'],
    gates: ['billing'],
  },
  {
    app: 'portal',
    title: 'Organization settings',
    path: '/settings/organization',
    keywords: ['members', 'team', 'invite'],
  },
  {
    app: 'portal',
    title: 'Invite a teammate',
    path: '/settings/organization',
    keywords: ['add user', 'member'],
    gates: ['invite'],
  },
  {
    app: 'portal',
    title: 'API tokens',
    path: '/settings/api-tokens',
    keywords: ['keys', 'integrations', 'mcp'],
  },
  {
    app: 'portal',
    title: 'Your account',
    path: '/settings/account',
    keywords: ['profile', 'password', 'email'],
  },
  {
    app: 'portal',
    title: 'Search history',
    path: '/settings/search',
    keywords: ['recent', 'clear', 'privacy'],
  },
];

export const APP_PAGES: readonly AppPage[] = [
  ...PULSE_PAGES,
  ...LEDGER_PAGES,
  ...CREW_PAGES,
  ...PROJECTS_PAGES,
  ...CRM_PAGES,
  ...WMS_PAGES,
  ...PORTAL_PAGES,
];

/**
 * The pages of one app as search rows, for a person who holds `gates`. `toHref` turns a page's path
 * into its address (the app's origin in front, and for the CRM the organization's slug).
 */
export function pagesFor(
  app: SearchApp,
  gates: ReadonlySet<string>,
  toHref: (path: string) => string,
): readonly SearchResult[] {
  return APP_PAGES.filter(
    (page) => page.app === app && (!page.gates || page.gates.some((gate) => gates.has(gate))),
  ).map((page) => ({
    id: `${page.app}:${page.title}`,
    app: page.app,
    kind: 'page' as const,
    title: page.title,
    subtitle: null,
    href: toHref(page.path),
    ...(page.keywords ? { keywords: page.keywords } : {}),
  }));
}
