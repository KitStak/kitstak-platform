/**
 * Billing lines report (fix list F-21): the fee lines of every draft and approved 3PL bill,
 * by client and billing period, so a schedule can send one client its charges. One row per
 * consolidated fee line (the rows that add up to the bill total); canceled and failed bills
 * are left out. PURE TS (client + server).
 */
import { CLIENT_FIELD, WAREHOUSE_FIELD, col, date, enumOf, num, text, type ReportDef } from './types';

/** Bill statuses the report lists: a canceled bill is never a charge. */
export const BILLING_LINE_BILL_STATUSES = ['Draft', 'Approved'] as const;

export const BILLING_LINES_DEF: ReportDef = {
  gridKey: 'report-billing-lines',
  title: 'Billing lines report',
  exportTitle: 'Billing Lines Report',
  path: '/api/reports/billing-lines',
  permission: 'settings.billing_report.view',
  helper: 'Fee lines of draft and approved bills. The amounts of a bill add up to its total.',
  fields: [
    CLIENT_FIELD,
    WAREHOUSE_FIELD,
    text('billNumber', 'Bill Number'),
    enumOf('billStatus', 'Bill Status', BILLING_LINE_BILL_STATUSES),
    text('contract', 'Contract'),
    date('periodStart', 'Period Start', { dateOnly: true }),
    date('periodEnd', 'Period End', { dateOnly: true }),
    text('feeName', 'Fee'),
    text('operationType', 'Operation Type'),
    num('quantity', 'Quantity'),
    num('amount', 'Amount'),
  ],
  columns: [
    col('billNumber', 'Bill Number', {
      width: 170,
      kind: 'strong',
      hrefKey: 'billHref',
      alwaysVisible: true,
    }),
    col('client', 'Client', { width: 170 }),
    col('contract', 'Contract', { width: 170 }),
    col('periodStart', 'Period Start', { kind: 'date', width: 130 }),
    col('periodEnd', 'Period End', { kind: 'date', width: 130 }),
    col('billStatus', 'Bill Status', { kind: 'pill', width: 120 }),
    col('feeName', 'Fee', { width: 200 }),
    col('operationType', 'Operation Type', { width: 140 }),
    col('chargeBy', 'Charge By', { width: 150, defaultHidden: true }),
    col('quantity', 'Quantity', { kind: 'decimal', width: 110 }),
    col('unitPrice', 'Rate', { kind: 'decimal', width: 100, exportType: 'number' }),
    col('lineTotal', 'Line Total', { kind: 'money', width: 120, defaultHidden: true }),
    col('minMaxAdjustment', 'Min/Max Adjustment', { kind: 'money', width: 150, defaultHidden: true }),
    col('amount', 'Amount', {
      kind: 'money',
      width: 120,
      tip: 'Line total plus any minimum or maximum price adjustment.',
    }),
    col('currency', 'Currency', { width: 90 }),
    col('warehouse', 'Warehouse', { width: 170, defaultHidden: true }),
    col('note', 'Note', { width: 220, defaultHidden: true }),
    col('calculatedAt', 'Calculated', { kind: 'datetime', width: 164, defaultHidden: true }),
  ],
  search: ['billNumber', 'feeName'],
  searchPlaceholder: 'Search by bill number or fee',
  defaultSort: ['-periodStart', 'billNumber', 'feeName'],
  rowKey: 'rowId',
};
