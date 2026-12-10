/** How a search row says where it lives: "Pulse › Job". Shared by the search list and the history page. */
import type { SearchApp, SearchKind, SearchResult } from './types';

export const APP_LABEL: Readonly<Record<SearchApp, string>> = {
  portal: 'Portal',
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

const KIND_LABEL: Readonly<Record<SearchKind, string>> = {
  app: 'App',
  page: 'Page',
  question: 'Answer',
  customer: 'Customer',
  vendor: 'Vendor',
  person: 'Person',
  job: 'Job',
  order: 'Order',
  product: 'Product',
  kit: 'Kit',
  work_order: 'Work order',
  invoice: 'Invoice',
  bill: 'Bill',
  project: 'Project',
  task: 'Task',
  board: 'Board',
  item: 'Item',
};

/** "Pulse › Job". An app row is just "App": its title already names it. */
export function whereLabel(result: SearchResult): string {
  if (result.kind === 'app' || result.kind === 'question') return KIND_LABEL[result.kind];
  return `${APP_LABEL[result.app]} › ${KIND_LABEL[result.kind]}`;
}
