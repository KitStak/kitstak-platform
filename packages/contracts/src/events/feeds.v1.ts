import { z } from 'zod';
import { envelope } from './workflow-fields';
// A feed is the source app's live view for a single organization. No record data crosses the boundary.
export const feedSources = {
  'crm_feed.invalidated.v1': {
    source: 'crm',
    tables: {
      items: { flows: ['04', '05', '06', '08'], consumers: ['projects', 'crew', 'wms', 'ledger'] },
      customer_links: { flows: ['07'], consumers: ['wms', 'ledger'] },
    },
  },
  'wms_feed.invalidated.v1': {
    source: 'wms',
    tables: {
      receipts: { flows: ['10', '14', '16'], consumers: ['projects', 'ledger', 'crm'] },
      purchase_order_lines: { flows: ['10', '14', '16'], consumers: ['projects', 'ledger', 'crm'] },
      purchase_orders: { flows: ['10', '14', '16'], consumers: ['projects', 'ledger', 'crm'] },
      count_plans: { flows: ['10'], consumers: ['projects'] },
      count_plan_lines: { flows: ['10'], consumers: ['projects'] },
      billing_reports: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      billing_report_lines: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      vas_operations: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      shipments: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      shipment_orders: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      shipment_packages: { flows: ['12', '16'], consumers: ['pulse', 'projects', 'crm'] },
      clients: { flows: ['15', '16'], consumers: ['portal', 'projects', 'ledger', 'crm', 'pulse'] },
      products: { flows: ['15', '16'], consumers: ['portal', 'projects', 'ledger', 'crm', 'pulse'] },
      work_orders: { flows: ['16', '38'], consumers: ['projects', 'crm', 'portal', 'crew'] },
      warehouses: { flows: ['16', '38'], consumers: ['projects', 'crm', 'portal', 'crew'] },
      users: { flows: ['16', '38'], consumers: ['projects', 'crm', 'portal', 'crew'] },
    },
  },
  'projects_feed.invalidated.v1': {
    source: 'projects',
    tables: {
      build_output: { flows: ['20'], consumers: ['ledger'] },
      program_ledger: { flows: ['20', '22'], consumers: ['ledger', 'crm', 'wms', 'portal'] },
      program_closes: { flows: ['20', '22'], consumers: ['ledger', 'crm', 'wms', 'portal'] },
      program_settings: { flows: ['20', '22'], consumers: ['ledger', 'crm', 'wms', 'portal'] },
      builds: { flows: ['21'], consumers: ['crew'] },
      build_schedules: { flows: ['21'], consumers: ['crew'] },
      build_schedule_lines: { flows: ['21'], consumers: ['crew'] },
      tasks: { flows: ['22'], consumers: ['crm', 'wms', 'portal'] },
      projects: { flows: ['22'], consumers: ['crm', 'wms', 'portal'] },
    },
  },
  'pulse_feed.invalidated.v1': {
    source: 'pulse',
    tables: {
      sites: { flows: ['23', '25'], consumers: ['crew', 'crm', 'wms', 'projects', 'portal'] },
      labor_classes: { flows: ['23', '25'], consumers: ['crew', 'crm', 'wms', 'projects', 'portal'] },
      jobs: { flows: ['23', '25'], consumers: ['crew', 'crm', 'wms', 'projects', 'portal'] },
      standards: { flows: ['23', '25'], consumers: ['crew', 'crm', 'wms', 'projects', 'portal'] },
      job_plans: { flows: ['23', '25'], consumers: ['crew', 'crm', 'wms', 'projects', 'portal'] },
      fact_days: { flows: ['24', '25', '35'], consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'] },
      job_stats: { flows: ['24', '25', '35'], consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'] },
      revenue_entries: {
        flows: ['24', '25', '35'],
        consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'],
      },
      production_entries: {
        flows: ['24', '25', '35'],
        consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'],
      },
      job_prices: { flows: ['24', '25', '35'], consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'] },
      periods: { flows: ['24', '25', '35'], consumers: ['ledger', 'projects', 'portal', 'crm', 'wms'] },
    },
  },
  'crew_feed.invalidated.v1': {
    source: 'crew',
    tables: {
      week_approvals: { flows: ['26', '27'], consumers: ['pulse', 'ledger'] },
      time_days: { flows: ['26', '27'], consumers: ['pulse', 'ledger'] },
      agency_submissions: { flows: ['26', '27'], consumers: ['pulse', 'ledger'] },
      person_wages: { flows: ['28'], consumers: ['pulse'] },
      labor_classes: { flows: ['28'], consumers: ['pulse'] },
      people: { flows: ['29', '38'], consumers: ['wms', 'projects', 'portal'] },
      time_off_requests: { flows: ['29', '38'], consumers: ['wms', 'projects', 'portal'] },
      person_certifications: { flows: ['29', '38'], consumers: ['wms', 'projects', 'portal'] },
      person_skills: { flows: ['29', '38'], consumers: ['wms', 'projects', 'portal'] },
    },
  },
  'ledger_feed.invalidated.v1': {
    source: 'ledger',
    tables: {
      bills: { flows: ['30'], consumers: ['pulse'] },
      periods: { flows: ['31'], consumers: ['pulse'] },
      invoices: { flows: ['32'], consumers: ['crm'] },
      payments: { flows: ['32'], consumers: ['crm'] },
      payment_applications: { flows: ['32'], consumers: ['crm'] },
    },
  },
  'portal_feed.invalidated.v1': {
    source: 'portal',
    tables: {
      customers: { flows: ['15', '33'], consumers: ['crm', 'ledger', 'crew', 'wms', 'projects', 'pulse'] },
      vendors: { flows: ['15', '33'], consumers: ['crm', 'ledger', 'crew', 'wms', 'projects', 'pulse'] },
      items: { flows: ['15', '33'], consumers: ['crm', 'ledger', 'crew', 'wms', 'projects', 'pulse'] },
      entitlements: {
        flows: ['34'],
        consumers: ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'],
      },
      record_links: { flows: ['36', '37'], consumers: ['projects', 'pulse', 'crm'] },
    },
  },
} as const;
export const feedEnvelope = z.object({
  ...envelope('feed', 'invalidated', 'portal'),
  type: z.string(),
  source: z.string(),
  entityType: z.string(),
  payload: z.object({ table: z.string(), operation: z.enum(['INSERT', 'UPDATE', 'DELETE']) }),
});
export function acceptsFeed(
  kind: string,
  source: string,
  consumer: string,
  body: unknown,
  org: string,
  eventId: string,
) {
  const parsed = feedEnvelope.safeParse(body);
  if (!parsed.success || !Object.hasOwn(feedSources, kind)) return false;
  const { data: e } = parsed;
  const contract = feedSources[kind as keyof typeof feedSources];
  const tables: Record<string, { consumers: readonly string[] }> = contract.tables;
  return (
    contract.source === source &&
    e.type === kind &&
    e.source === source &&
    e.entityType === source + '_feed' &&
    e.tenantId === org &&
    e.entityId === org &&
    e.eventId === eventId &&
    Object.hasOwn(tables, e.payload.table) &&
    tables[e.payload.table]?.consumers.includes(consumer) === true
  );
}
