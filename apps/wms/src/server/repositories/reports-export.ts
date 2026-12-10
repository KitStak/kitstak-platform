/** Export providers for every M13 report grid (BUILD_PLAN 0.6), wired via `src/server/exports/providers/report-*.ts`. */
import { CHANNEL_SALES_DEF, ORDER_INVENTORY_DEF } from '@/lib/grid-defs/reports/orders';
import {
  REPLENISHMENT_DEF,
  SERIAL_RECEIPTS_DEF,
  SERIAL_SHIPMENTS_DEF,
  SERIAL_TRACKING_DEF,
  SNAPSHOT_DEF,
} from '@/lib/grid-defs/reports/inventory';
import {
  CHANGE_LOG_DEF,
  EXPORT_HISTORY_DEF,
  MISSING_LOG_DEF,
  SERIAL_TRANSACTIONS_DEF,
  TRANSACTION_HISTORY_DEF,
} from '@/lib/grid-defs/reports/logs';
import { PO_RECEIVING_DEF, USER_PERFORMANCE_DEF } from '@/lib/grid-defs/reports/receiving';
import { AGING_DEF, UTILIZATION_DEF } from '@/lib/grid-defs/reports/analysis';
import { reportExportProvider } from './reports-api';
import { listAging, listUtilization } from './reports-analysis';
import { listChannelSales, listOrderInventory } from './reports-orders';
import {
  listReplenishment,
  listSerialReceipts,
  listSerialShipments,
  listSerialTracking,
  listSnapshot,
} from './reports-inventory';
import {
  listChangeLog,
  listExportHistory,
  listMissingLog,
  listSerialTransactions,
  listTransactions,
} from './reports-logs';
import { listPoReceiving, listUserPerformance } from './reports-receiving';
import { ORDER_LINES_DEF } from '@/lib/grid-defs/reports/order-lines';
import { listOrderLines } from './reports-order-lines';
import { BILLING_LINES_DEF } from '@/lib/grid-defs/reports/billing';
import { listBillingLines } from './reports-billing';

export const channelSalesExport = reportExportProvider(CHANNEL_SALES_DEF, listChannelSales);
export const orderInventoryExport = reportExportProvider(ORDER_INVENTORY_DEF, listOrderInventory);
export const serialNumbersExport = reportExportProvider(SERIAL_TRACKING_DEF, listSerialTracking);
export const serialShipmentsExport = reportExportProvider(SERIAL_SHIPMENTS_DEF, listSerialShipments);
export const serialReceiptsExport = reportExportProvider(SERIAL_RECEIPTS_DEF, listSerialReceipts);
export const replenishmentExport = reportExportProvider(REPLENISHMENT_DEF, listReplenishment);
export const inventorySnapshotExport = reportExportProvider(SNAPSHOT_DEF, listSnapshot);
export const changeLogExport = reportExportProvider(CHANGE_LOG_DEF, listChangeLog);
export const transactionHistoryExport = reportExportProvider(TRANSACTION_HISTORY_DEF, listTransactions);
export const serialTransactionsExport = reportExportProvider(SERIAL_TRANSACTIONS_DEF, listSerialTransactions);
export const missingLogExport = reportExportProvider(MISSING_LOG_DEF, listMissingLog);
export const exportHistoryExport = reportExportProvider(EXPORT_HISTORY_DEF, listExportHistory);
export const poReceivingExport = reportExportProvider(PO_RECEIVING_DEF, listPoReceiving);
export const userPerformanceExport = reportExportProvider(USER_PERFORMANCE_DEF, listUserPerformance);
export const inventoryAgingExport = reportExportProvider(AGING_DEF, listAging);
export const locationUtilizationExport = reportExportProvider(UTILIZATION_DEF, listUtilization);
export const orderLinesExport = reportExportProvider(ORDER_LINES_DEF, listOrderLines);
export const billingLinesExport = reportExportProvider(BILLING_LINES_DEF, listBillingLines);
