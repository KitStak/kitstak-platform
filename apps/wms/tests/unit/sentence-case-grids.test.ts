/**
 * UX-03: the column headings and filter names of the count, inventory, kit, work order, return and
 * report grids are in sentence case, and so are the rule conditions, the billing conditions, the date
 * choices of a filter and the permission editor. The files a person downloads and the column ids that saved views hold
 * do not follow the screen, so both are pinned here.
 */
import type { ColumnDef } from '@tanstack/react-table';
import { describe, expect, it } from 'vitest';
import { locationColumns, lpColumns, productColumns } from '@/components/counts/count-plan-drawer';
import { buildLineColumns, buildPlanColumns } from '@/components/counts/counts-columns';
import { importTitle } from '@/components/integrations/imports-hub';
import { buildAtpColumns } from '@/components/inventory/atp-page';
import { buildBucketColumns } from '@/components/inventory/by-location-columns';
import { ATTRIBUTE_COPY } from '@/components/inventory/by-location-types';
import { buildTotalColumns } from '@/components/inventory/total-inventory-page';
import { buildKitComponentColumns } from '@/components/kits/kit-components-page';
import { buildKitInventoryColumns } from '@/components/kits/kit-inventory-page';
import { DATE_PRESET_OPTIONS } from '@/components/grid/filter-builder/date-presets';
import { buildReportColumns } from '@/components/reports/report-cells';
import { buildReturnColumns } from '@/components/returns/return-columns';
import { buildWoColumns } from '@/components/work-orders/wo-columns';
import { PERMISSION_MATRIX } from '@/lib/grid-defs/admin/roles';
import * as counts from '@/lib/grid-defs/counts/count-grids';
import * as rules from '@/lib/grid-defs/integrations/rule-fields';
import { ATP_FIELDS } from '@/lib/grid-defs/inventory/atp';
import { BY_LOCATION_FIELDS } from '@/lib/grid-defs/inventory/by-location';
import { TOTAL_INVENTORY_FIELDS } from '@/lib/grid-defs/inventory/total-inventory';
import { CHARGE_IF_FIELDS } from '@/lib/grid-defs/organization/billing';
import * as reportAnalysis from '@/lib/grid-defs/reports/analysis';
import * as reportBilling from '@/lib/grid-defs/reports/billing';
import * as reportInventory from '@/lib/grid-defs/reports/inventory';
import * as reportLogs from '@/lib/grid-defs/reports/logs';
import * as reportLines from '@/lib/grid-defs/reports/order-lines';
import * as reportOrders from '@/lib/grid-defs/reports/orders';
import * as reportReceiving from '@/lib/grid-defs/reports/receiving';
import { exportColumnsOf, exportTitleOf, type ReportDef } from '@/lib/grid-defs/reports/types';
import { RETURN_GRID_FIELDS } from '@/lib/grid-defs/returns/return-orders';
import { KIT_COMPONENT_FIELDS, KIT_INVENTORY_FIELDS } from '@/lib/grid-defs/work-orders/kits';
import { WORK_ORDER_GRID_FIELDS } from '@/lib/grid-defs/work-orders/work-orders';
import { screenLabel } from '@/lib/screen-label';
import { resolveExportProvider } from '@/server/exports/runner';
import { getGridExportDef } from '@/server/exports/grid-keys';
import { IMPORT_DEFINITIONS } from '@/server/imports/registry';
import { KEEPS_CAPITALS, titleCaseWords } from './sentence-case-rule';

const handlers = {
  onDetails: () => undefined,
  onQuantity: () => undefined,
  onTransfer: () => undefined,
  can: { add: true, adjust: true, remove: true, transfer: true },
};

/** Loosely typed on purpose: only the id and the texts of a column are read here. */
type AnyColumn = Pick<ColumnDef<never, unknown>, 'id' | 'header' | 'meta'>;
const COLUMNS = {
  'count plans': buildPlanColumns(),
  'count lines by location': buildLineColumns('locations'),
  'count lines by SKU': buildLineColumns('skus'),
  'count lines of a plan': buildLineColumns('plan'),
  'count location picker': locationColumns,
  'count product picker': productColumns,
  'count LP picker': lpColumns,
  'inventory by location': buildBucketColumns(handlers),
  'total inventory': buildTotalColumns(),
  'available to promise': buildAtpColumns(),
  'kit inventory': buildKitInventoryColumns(),
  'kit components': buildKitComponentColumns(),
  'work orders': buildWoColumns(),
  'return orders': buildReturnColumns(),
} as unknown as Readonly<Record<string, readonly AnyColumn[]>>;

const FIELDS: Readonly<Record<string, readonly { readonly label: string }[]>> = {
  'count plans': counts.COUNT_PLAN_FIELDS,
  'count lines by location': counts.COUNT_LOCATION_FIELDS,
  'count lines by SKU': counts.COUNT_SKU_FIELDS,
  'count location picker': counts.COUNT_LOCATION_PICKER_FIELDS,
  'count product picker': counts.COUNT_PRODUCT_PICKER_FIELDS,
  'count LP picker': counts.COUNT_LP_PICKER_FIELDS,
  'inventory by location': BY_LOCATION_FIELDS,
  'inventory attributes': Object.values(ATTRIBUTE_COPY),
  'total inventory': TOTAL_INVENTORY_FIELDS,
  'available to promise': ATP_FIELDS,
  'kit inventory': KIT_INVENTORY_FIELDS,
  'kit components': KIT_COMPONENT_FIELDS,
  'work orders': WORK_ORDER_GRID_FIELDS,
  'return orders': RETURN_GRID_FIELDS,
};

const FILES = [
  'count-plans',
  'count-locations',
  'count-skus',
  'inventory-by-location',
  'inventory-total',
  'inventory-atp',
  'kit-inventory',
  'kit-components',
  'work-orders',
  'return-orders',
];

const isReport = (value: unknown): value is ReportDef =>
  typeof value === 'object' && value !== null && 'gridKey' in value && 'columns' in value && 'path' in value;
const REPORTS = [
  reportAnalysis,
  reportBilling,
  reportInventory,
  reportLogs,
  reportLines,
  reportOrders,
  reportReceiving,
].flatMap((module) => Object.values(module).filter(isReport));

const KEEPS = new Set([
  ...KEEPS_CAPITALS,
  'UOM',
  'SO',
  'UPC',
  'ABC',
  'BOL',
  'ID',
  'LPN',
  'LPs',
  'RMA',
  'SKUs',
  'UCC',
  'X',
  '(SO',
  '(PO',
  'LP/location',
]);
const mapValues = <T, R>(record: Readonly<Record<string, T>>, fn: (value: T) => R) =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fn(value)]));
const broken = (labels: readonly string[]) =>
  labels.filter((label) => titleCaseWords(label, KEEPS).length > 0 || /\/[A-Z][a-z]/.test(label));

describe('grids in sentence case', () => {
  it('holds for every column heading', () => {
    const texts = Object.entries(COLUMNS).flatMap(([grid, columns]) =>
      columns
        .flatMap((column) => [column.header, column.meta?.label])
        .filter((text): text is string => typeof text === 'string')
        .map((text) => ({ grid, text })),
    );
    expect(texts.length).toBeGreaterThan(300);
    expect(texts.filter(({ text }) => broken([text]).length > 0)).toEqual([]);
  });

  it('holds for every filter name', () => {
    expect(mapValues(FIELDS, (fields) => broken(fields.map((field) => field.label)))).toEqual(
      mapValues(FIELDS, () => []),
    );
  });

  it('holds for the headings, filters and title of every report', () => {
    expect(REPORTS).toHaveLength(18);
    const texts = REPORTS.flatMap((def) => [
      def.title,
      ...buildReportColumns(def.columns).map((column) => String(column.meta?.label)),
      ...def.fields.map((field) => screenLabel(field.label)),
    ]);
    expect(broken(texts)).toEqual([]);
    expect(screenLabel('From LP Number')).toBe('From LP number');
    expect(screenLabel('Lot / Batch Number')).toBe('Lot / batch number');
  });

  it('holds for the rule conditions, sort orders and actions', () => {
    const texts = [
      ...rules.PUTAWAY_CONDITION_FIELDS,
      ...rules.ORDER_CONDITION_FIELDS,
      ...rules.PURCHASE_ORDER_CONDITION_FIELDS,
      ...rules.INVENTORY_CONDITION_FIELDS,
      ...rules.PUTAWAY_ORDER_BY,
      ...rules.ALLOCATION_ORDER_BY,
      ...rules.PUTAWAY_ACTION_DEFS,
      ...rules.DATE_PRESETS,
    ].map((entry) => entry.label);
    expect(broken(texts)).toEqual([]);
  });

  it('holds for the date choices of a filter and the billing conditions', () => {
    expect(broken(DATE_PRESET_OPTIONS.map((option) => option.label))).toEqual([]);
    expect(broken(CHARGE_IF_FIELDS.map((field) => field.label))).toEqual([]);
  });

  it('holds for the permission editor', () => {
    const texts = PERMISSION_MATRIX.flatMap((group) => [
      group.label,
      ...group.sections.flatMap((section) => [
        section.label,
        ...section.pages.flatMap((page) => [page.label, ...page.actions.map((action) => action.label)]),
      ]),
    ]);
    expect(texts.length).toBeGreaterThan(200);
    expect(broken(texts)).toEqual([]);
  });

  it('holds for the import names on screen', () => {
    expect(broken(IMPORT_DEFINITIONS.map((definition) => importTitle(definition.title)))).toEqual([]);
    expect(importTitle('Bulk Import LP Capacity')).toBe('Bulk import LP capacity');
  });
});

describe('what does not follow the screen', () => {
  it('gives every column an id, which saved views hold', () => {
    expect(mapValues(COLUMNS, (columns) => columns.map((column) => column.id).join(' ')))
      .toMatchInlineSnapshot(`
      {
        "available to promise": "sku productName currentAtp plannedAtp sellableQty pickableQty openSoQty openPoQty warehouse client totalQty damagedQty undamagedQty allocatedSoQty onHandQty unallocatedSoQty barcode kitType",
        "count LP picker": "number lpType locationCode clientName skuCount onHand",
        "count lines by SKU": "sku planCode operationType createdByName warehouseCode jobCode locationCode startedAt completedAt initialStockQty approvedStockQty approvedCountQty difference countedQty isRecountLine recounted countUserName note inventoryUpdatedAt inventoryUpdatedByName status",
        "count lines by location": "locationCode skuList lpNumber warehouseCode jobCode planCode operationType createdByName startedAt completedAt skuCount initialStockQty approvedStockQty approvedCountQty difference countedQty isRecountLine recounted countUserName note inventoryUpdatedAt inventoryUpdatedByName status",
        "count lines of a plan": "locationCode skuList status countedQty approvedStockQty difference approvedCountQty initialStockQty skuCount warehouseCode jobCode planCode operationType createdByName startedAt completedAt isRecountLine recounted countUserName note inventoryUpdatedAt inventoryUpdatedByName",
        "count location picker": "code locationType locationGroup zone abcCode aisle rack level isLocked preventAllocation lastCountedAt skuCount onHand",
        "count plans": "code status warehouseCode jobCodes startedAt completedAt skuCount countedSkuCount locationCount cancelledLineCount countedLocationCount createdAt countType isAi operationType createdByName countObject scheduledAt inventoryUpdatedAt inventoryUpdatedByName",
        "count product picker": "sku clientName productType productGroup isKit tracking status lastCountedAt onHand",
        "inventory by location": "image client sku location barcode productName totalPackQty allocatedPackQty allocatedQty freePackQty freeQty packType uomPackType totalQty lotNumber expiryDate productType productGroup warehouse locationGroup locationZone locationType areaType replenishmentType walkingPathPriority poNumber lpNumber parentLpNumber originalLpNumber lpType parentLpType originalParentLpNumber mobileCart status damageReason receivedAt productionDate rowActions",
        "kit components": "warehouseCode clientName sku name productType productGroup includedKitsText totalOrderQty totalInventoryQty totalAvailableQty reorderQty",
        "kit inventory": "warehouseCode clientName sku name requiredKittingQty netKittingCapacity currentInventoryQty pendingOrderQty totalInventoryCapacity kitType barcode packType productType productGroup",
        "return orders": "shipmentOrderCode rmaCode status sku storeOrderNumber store returnAddress fromCountry requestedQty returnedQty packType customerName carrierName carrierServiceName trackingNumber createdAt createdByName shipmentOrderDate deliveryDate expectedReturnDate actualReturnDate warehouseCode clientName tagNames lineStatus companyName source disposition customerReturnReason actualReturnReason",
        "total inventory": "image warehouse client sku productName availableQty uomQty byLocation uomPackType totalQty openSoQty undamagedQty undamagedAvailableQty kitType productType productGroup damagedQty",
        "work orders": "code jobCode warehouseCode clientName status age operationType type tags kitSku requestedQty processedQty extraNote kittingInstructions createdAt plannedStartAt plannedFinishAt actualStartAt actualFinishAt cancelledAt",
      }
    `);
  });

  it('keeps the headers of the downloaded files', () => {
    const headers = Object.fromEntries(
      FILES.map((key) => {
        const file = getGridExportDef(key)!;
        const columns = resolveExportProvider(file).columns!;
        return [`${key}: ${file.title}`, columns.map((column) => column.label).join(' | ')];
      }),
    );
    expect(headers).toMatchInlineSnapshot(`
      {
        "count-locations: Count Location Details": "Location | Warehouse | Job Code | Count Code | Count Operation Type | Created By | Count Started Time | Count Completed Time | Status | Num. of SKU | Approved Stock Qty | Initial Stock Qty | Approved Count Qty | Counted Qty | Recount Line | Recounted Location | % Difference | Count User | Note | Inventory Updated Date Time | Inventory Update User",
        "count-plans: Count Plans": "Count Code | Warehouse | Job Code | Count Started Time | Count Completed Time | Number of SKU | Counted SKU | Number of Location | Counted Locations | Created Time | Status | Count Type | AI Count Plan | Count Operation Type | Created By | Count Object | Lock Locations | Scheduled Count Date | Inventory Updated Date Time | Inventory Update User",
        "count-skus: Count SKU Details": "SKU Code | Product Name | Location | Warehouse | Job Code | Count Code | Count Operation Type | Created By | Count Started Time | Count Completed Time | Status | Approved Stock Qty | Initial Stock Qty | Approved Count Qty | Counted Qty | Recount Line | Recounted SKU | % Difference | Count User | Note | Inventory Updated Date Time | Inventory Update User",
        "inventory-atp: Available To Promise": "Warehouse | Client | SKU | Product Name | Barcode | Kit Type | Total Quantity | Damaged Qty | Undamaged Quantity | Allocated SO Item Qty | Open SO Qty | Open PO Qty | Current ATP | Planned ATP Qty | On Hand Qty | Sellable Qty | Pickable Qty | Unallocated SO Item Qty",
        "inventory-by-location: Inventory by Location": "Client | SKU | Barcode | Product Name | Total Pack Qty | Allocated Pack Qty | Allocated UOM Qty | Free Quantity | Free UOM Qty | Pack Type | UOM Pack Type | UOM Quantity | Lot/Batch Number | Expiry Date | Product Type | Product Group | Warehouse | Location | Location Group | Location Zone | Location Type | Area Type | Replenishment Location Type | Walking Path Priority | PO Number | LPN | Parent LP | Original LP Number | LP Type | Parent LP Type | Original Parent LP | Mobile Cart | Inventory Status | Damage Reason | Receiving Date | Production Date",
        "inventory-total: Total Inventory": "Warehouse | Client | SKU | Product Name | UOM Pack Type | UOM Quantity | Available UOM Qty | Total Quantity | Open SO Qty | Undamaged Quantity | Undamaged Available UOM Qty | Kit Type | Product Type | Product Group | Damaged Qty",
        "kit-components: Kit Component Inventory Availability": "Warehouse | Client | Component SKU | Component Product Name | Product Type | Product Group | Included Kits | Total Order Quantity | Total Inventory Quantity | Total Available Inventory Quantity | Reorder Quantity",
        "kit-inventory: Kit Inventory": "Warehouse | Client | SKU | Kit Type | Barcode | Product Name | Pack Type Name | Product Type | Product Group | Pending Order Quantity | Net Kitting Capacity | Total Inventory Capacity | Current Inventory Quantity | Required Kitting Quantity | Last Updated",
        "return-orders: Return Orders": "Shipment Order Code | RMA Code | Store Order Number | Store | Company Name | Return Address | From Country Name | Status | Requested Quantity | Returned Quantity | SKU | Customer Name | Carrier Name | Carrier Shipping Option Name | Tracking Number | Pack Type | Return Order Created Date | Shipment Order Date | Shipment Order Delivery Date | Expected Return Date | Actual Return Date | Created By | Warehouse | Client | Tags | Line Status | Source | Disposition | Customer Return Reason | Actual Return Reason",
        "work-orders: Work Orders": "Work Order Code | Warehouse | Client | Work Order Status | Age | Work Order Operation Type | Work Order Type | Tags | Job Code | Kit SKU | Requested Kit Quantity | Processed Quantity | Extra Notes | Kitting Instructions | Created Date (warehouse time) | Planned Start Date (warehouse time) | Planned Finish Date (warehouse time) | Actual Start Date (warehouse time) | Actual Finish Date (warehouse time) | Cancellation Date (warehouse time)",
      }
    `);
    expect(
      counts.COUNT_DETAIL_EXPORT_COLUMNS.map((column) => column.label).join(' | '),
    ).toMatchInlineSnapshot(
      `"Count Code | Job Code | Location | SKU | Product Name | LP | Lot/Batch Number | Expiry Date | Pack Type | System Qty | Counted Qty | Difference | Line Status | Recount Line | Counted By | Counted At"`,
    );
  });

  it('keeps the headers of the downloaded reports', () => {
    const headers = Object.fromEntries(
      REPORTS.map((def) => [
        `${def.gridKey}: ${exportTitleOf(def)}`,
        exportColumnsOf(def)
          .map((column) => column.label)
          .join(' | '),
      ]),
    );
    expect(headers).toMatchInlineSnapshot(`
      {
        "report-billing-lines: Billing Lines Report": "Bill Number | Client | Contract | Period Start | Period End | Bill Status | Fee | Operation Type | Charge By | Quantity | Rate | Line Total | Min/Max Adjustment | Amount | Currency | Warehouse | Note | Calculated",
        "report-change-log: Change Log": "Type | Transaction Date | Source | Changed Module | Code | Changed Property | Changed From | Changed To | Message",
        "report-channel-sales: Channel Sales Report": "SKU | Product Name | Sold Quantity | # Shipment Orders | Revenue | Channel | Store Name | Warehouse | Client | Barcode | Pack Type | Last Shipment Date | Has Sales?",
        "report-export-history: Excel Export History": "Export Type | Action | Status | Row Count | Export Date | Exported By | Filters | Finished | Error Message",
        "report-inventory-aging: Inventory Aging Report": "SKU | Product Name | Age (Days) | Aging Bucket | On Hand | Client | Location | LP Number | Lot Batch Number | Expiry Date | Received Date | Inventory Status | Warehouse",
        "report-inventory-snapshot: Inventory Snapshot Report": "Warehouse | Client | Snapshot Day | Snapshot Date | SKU | Location | LP Number | UOM Qty | Pack Qty | Lot Batch Number | Expiry Date | Damage Reason | Parent LP Number | UOM Pack Type | Pack Type | Inventory Status | Product Height | Product Length | Product Weight | Product Width | Latest Snapshot?",
        "report-location-utilization: Location Utilization Report": "Location | Utilization % | Utilization | On Hand Units | Capacity (Units) | Free Capacity | Capacity Source | Used Cube (in³) | Location Cube (in³) | Zone | Area Type | Location Type | Capacity Rule | Estimated? | SKU Count | LP Count | Warehouse",
        "report-missing-log: Missing Log": "Wave ID | Job Code | Shipment Order Code | SKU | Product Name | Pack Type | Barcode | LPN | Parent LP | Parent LP Type | Missing Pack Quantity | Location | Inventory Quantity | Is Retain | Entry Date | Entered By | Notes | Warehouse | Client",
        "report-order-inventory: Order Inventory": "Order Code | Warehouse | Client | Store Order Number | Job Code | Work Order Code | Wave No | SKU | Pack Type | UOM Pack Type | Barcode | Allocated UOM Qty | Allocated Pack Qty | Inventory Status | Location | LPN | Parent LP | Original LP Number | Original Parent LP | Parent LP Type | Lot / Batch Number | Expiry Date | Damage Reason | PO Number | Production Date | Receiving Date | LPN Weight | LPN Height | LPN Length | LPN Width",
        "report-order-lines: Order Line Progress": "Order Code | Line State | SKU | Product Name | Required Qty | Picked Qty | Packed Qty | To Pick | To Pack | Order Status | Order Group | Warehouse | Client | Pack Type | Order Date | Expected Ship Date",
        "report-po-receiving: PO Receiving Report": "PO Code | SKU | Pack Type | PO Quantity | Units per Pack | PO UOM Quantity | Received UOM Quantity | Receiving Difference | PO Status | Damaged Quantity | Product Name | Warehouse | Client | Barcode",
        "report-replenishment: Dynamic Replenishment Report": "Warehouse | Client | SKU | Product Name | Min Replenishment Level | Max Replenishment Level | Source Location Total Quantity | Source Location Free Quantity | Target Location Available Qty | Open Order Quantity | Open Replenish Task Qty | To Replenish Quantity",
        "report-serial-numbers: Serial Number Report": "Warehouse | Client | SKU | Product Name | Primary Serial Number | Secondary Serial Number | Current Location | Last Reference | Entry Date Time | Serial Status",
        "report-serial-receipts: Serial Number Receiving History": "Receipt ID | SKU | Product Name | Barcode | Purchase Order Code | Primary Serial Number | Secondary Serial Number | Lot Batch Number | Expiry Date | Pack Type | Receiving Type | Receiving Date | Purchase Order Type | Note | Warehouse | Client | Location | LP Number | Parent LP | Damage Reason Name | Receiving User | Vendor",
        "report-serial-shipments: Serial Number Shipment History": "SKU | Product Name | Primary Serial Number | Secondary Serial Number | Shipment Order Code | Store Order Number | Lot Batch Number | Expiry Date | Pack Type | Barcode | Shipment Date Time | Shipment Order Type | Note | Warehouse | Client | Location | LP Number | Parent LP | Carrier | Tracking Number",
        "report-serial-transactions: Serial Number Transaction History": "Transaction Type | SKU | Product Name | Primary Serial Number | Secondary Serial Number | Serial Status | Warehouse | Client | Shipment Order Code | Original Order Code | Purchase Order Code | From Location | To Location | From LP Number | To LP Number | Source Parent LP | Source Parent LP Type | Target Parent LP | Target Parent LP Type | Damage Reason Name | Expiry Date | Lot Batch Number | Store Order Number | Transaction Date | Transaction User",
        "report-transaction-history: Transaction History": "Transaction Type | Transaction Date | SKU | Product Name | Source Location | Target Location | Action UOM Quantity | Action Pack Quantity | On Hand Before | On Hand Change | On Hand After | Transaction User | Warehouse | Client | Shipment Order Code | Purchase Order Code | Adjustment Reason | Count Plan Code | Original Order Code | Shipment Order Type | PO Number | RMA Number | Receiving Date | Work Order Code | Algorithm Name | Algorithm Rule Name | Barcode | From Pack Type | To Pack Type | UOM Pack Type | From Location Group | From Location Area Type | To Location Group | To Location Area Type | Source LPN | From Original LP | Target LPN | To Original LP | Source Parent LP | From Original Parent LP | Source Parent LP Type | Target Parent LP | To Original Parent LP | Target Parent LP Type | From Damage Reason | To Damage Reason | From Expire Date | To Expire Date | From Lot / Batch | To Lot / Batch | From Production Date | To Production Date | Note",
        "report-user-performance: User Performance Report": "Warehouse | User | Activity Date | Picked Order Qty | Picked Order Line Qty | Picked Item Qty | Packed Order Qty | Packed Order Line Qty | Packed Item Qty | Replenished Item Quantity | Replenished LP Quantity | Received Item Quantity | Sorted Order Qty | Sorted Order Line Qty | Sorted Item Qty | Received LP Quantity | Counted Item Quantity | Counted Location | Returned Item Quantity | Returned Order Quantity | Tasks | Timed Tasks % | Timed Minutes",
      }
    `);
  });

  it('keeps the registered import names, which name the template and error files', () => {
    expect(IMPORT_DEFINITIONS.map((definition) => definition.title).join(' | ')).toMatchInlineSnapshot(
      `"Bulk Import Shipment Orders | Bulk Update Shipment Orders | Import Serial Numbers | Import Purchase Order | Import PO Serial Numbers | Import Inventory | Import Location Count Plan | Import SKU Count Plan | Bulk Import Work Orders | Bulk Import Products | Bulk Update Products | Bulk Import Pack Types & Barcodes | Bulk Import Warehouse Replenishment Levels | Bulk Import SKU Based Inventory Allocation | Bulk Update Kit Components | Bulk Import Product Listings | Bulk Import Locations | Bulk Update Locations | Bulk Import Product Capacity | Bulk Update Product Capacity | Bulk Import LP Capacity | Bulk Update LP Capacity | Import LP Number | Bulk Import Clients | Bulk Import VAS Operations | Bulk Import Users | Import User-Role | Assign/Unassign User-Warehouse | Assign/Unassign User-Client"`,
    );
  });
});
