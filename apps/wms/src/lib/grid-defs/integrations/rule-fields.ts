/**
 * Rule-builder catalogs for algorithms and workflows (spec 06 §3–§5). PURE: imported by the
 * condition/action/order-by modals and by the server validators.
 *
 * Every field key is a fact produced by the foundation fact builders (`orderFacts`,
 * `bucketFacts`, putaway `ruleFacts`), so a saved condition always evaluates.
 */
import type { RuleComparator } from '@/lib/enums';
import { isConditionGroup, type RuleCondition, type RuleConditionNode } from '@/lib/domain-types';
import {
  ABC_CODES,
  ADDRESS_TYPES,
  AREA_TYPES,
  CUSTOM_FIELD_SLOTS,
  LOCATION_TYPES,
  ORDER_CHANNELS,
  PO_TYPES,
  PRIORITIES,
  RULE_COMPARATORS,
  SO_STATUSES,
} from '@/lib/enums';

export type RuleValueKind =
  | 'text'
  | 'number'
  | 'date'
  | 'boolean'
  | 'enum'
  | 'lookup'
  | 'client'
  | 'warehouse'
  | 'retailer'
  | 'package';

export interface RuleFieldDef {
  readonly key: string;
  readonly label: string;
  readonly kind: RuleValueKind;
  /** Static options for `enum`. */
  readonly options?: readonly string[];
  /** Data Setup type for `lookup` (values are lookup ids). */
  readonly lookup?: string;
  readonly group?: string;
}

const f = (
  key: string,
  label: string,
  kind: RuleValueKind,
  extra: Partial<RuleFieldDef> = {},
): RuleFieldDef => ({ key, label, kind, ...extra });

/* ---------------- comparators ---------------- */

export const COMPARATOR_LABELS = {
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  notContains: 'excludes',
  startsWith: 'starts with',
  endsWith: 'ends with',
  in: 'in',
  notIn: 'not in',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  between: 'is between',
  isEmpty: 'is empty',
  isNotEmpty: 'is not empty',
  dateIs: 'is',
} as Readonly<Record<RuleComparator, string>>;

const DATE_LABELS: Partial<Record<RuleComparator, string>> = {
  gt: 'is after',
  lt: 'is before',
  between: 'is between',
  isEmpty: 'is empty',
  isNotEmpty: 'is not empty',
};

/* ---------------- relative date presets (Logiwa date comparators) ---------------- */

/**
 * Relative date comparator: the value is a date-spec string from `server/query/date-presets`
 * ("today", "last7d", "ahead3d", "withinNext5d", "mon", ...), resolved when the rule runs so it
 * never goes stale. Turns on by itself once foundation adds "dateIs" to RULE_COMPARATORS and to
 * `compareScalar` (REQ-AI-R5-1).
 */
export const DATE_SPEC_COMPARATOR = 'dateIs' as RuleComparator;
export const RELATIVE_DATES_SUPPORTED: boolean = (RULE_COMPARATORS as readonly string[]).includes('dateIs');

export interface DatePresetDef {
  /** Spec prefix. Presets with `needsDays` get "<N>d" appended. */
  readonly key: string;
  readonly label: string;
  readonly needsDays: boolean;
}

/** Logiwa order: Today, Last 3/7/30/90 Days, Last 12 Months, X Days Ahead/Before, Within Next/Past X Days, Monday to Sunday. */
export const DATE_PRESETS: readonly DatePresetDef[] = [
  { key: 'today', label: 'Today', needsDays: false },
  { key: 'last3d', label: 'Last 3 days', needsDays: false },
  { key: 'last7d', label: 'Last 7 days', needsDays: false },
  { key: 'last30d', label: 'Last 30 days', needsDays: false },
  { key: 'last90d', label: 'Last 90 days', needsDays: false },
  { key: 'last12m', label: 'Last 12 months', needsDays: false },
  { key: 'ahead', label: 'X days ahead and more', needsDays: true },
  { key: 'before', label: 'X days before and more', needsDays: true },
  { key: 'withinNext', label: 'Within next X days', needsDays: true },
  { key: 'withinPast', label: 'Within past X days', needsDays: true },
  { key: 'mon', label: 'Monday', needsDays: false },
  { key: 'tue', label: 'Tuesday', needsDays: false },
  { key: 'wed', label: 'Wednesday', needsDays: false },
  { key: 'thu', label: 'Thursday', needsDays: false },
  { key: 'fri', label: 'Friday', needsDays: false },
  { key: 'sat', label: 'Saturday', needsDays: false },
  { key: 'sun', label: 'Sunday', needsDays: false },
];
const PRESET_BY_KEY = new Map(DATE_PRESETS.map((p) => [p.key, p]));
export const MAX_PRESET_DAYS = 3650;

/** Serialises a preset (+ days) to the date-spec grammar. */
export function datePresetValue(key: string, days?: number | null): string {
  const def = PRESET_BY_KEY.get(key);
  if (!def) return key;
  return def.needsDays ? `${key}${Math.max(0, Math.min(MAX_PRESET_DAYS, Math.trunc(days ?? 0)))}d` : key;
}

/** Splits a stored spec into preset + days. Returns null when it is not a known preset. */
export function parseDatePresetValue(
  value: unknown,
): { readonly preset: DatePresetDef; readonly days: number | null } | null {
  if (typeof value !== 'string') return null;
  const direct = PRESET_BY_KEY.get(value);
  if (direct && !direct.needsDays) return { preset: direct, days: null };
  const m = /^(ahead|before|withinNext|withinPast)(\d{1,4})d$/.exec(value);
  if (!m) return null;
  return { preset: PRESET_BY_KEY.get(m[1] as string) as DatePresetDef, days: Number(m[2]) };
}

/** "Within next 5 days", "Last 7 days", "Monday". */
export function describeDatePreset(value: unknown): string {
  const p = parseDatePresetValue(value);
  if (!p) return String(value ?? '');
  if (!p.preset.needsDays) return p.preset.label;
  const n = p.days ?? 0;
  return p.preset.label.replace('X days', `${n} ${n === 1 ? 'day' : 'days'}`);
}

export function comparatorsFor(kind: RuleValueKind): readonly RuleComparator[] {
  switch (kind) {
    case 'enum':
    case 'lookup':
    case 'client':
    case 'warehouse':
    case 'retailer':
    case 'package':
      return ['in', 'notIn'];
    case 'number':
      return ['gt', 'lt', 'between', 'equals'];
    case 'text':
      return ['equals', 'contains', 'startsWith', 'endsWith', 'notContains', 'isEmpty', 'isNotEmpty'];
    case 'date':
      return RELATIVE_DATES_SUPPORTED
        ? [DATE_SPEC_COMPARATOR, 'between', 'gt', 'lt', 'isEmpty', 'isNotEmpty']
        : ['gt', 'lt', 'between', 'isEmpty', 'isNotEmpty'];
    case 'boolean':
      return ['equals'];
  }
}

export function comparatorLabel(kind: RuleValueKind, comparator: RuleComparator): string {
  return (kind === 'date' ? DATE_LABELS[comparator] : undefined) ?? COMPARATOR_LABELS[comparator];
}

/** Comparators that take no value. */
export const VALUELESS: ReadonlySet<RuleComparator> = new Set(['isEmpty', 'isNotEmpty']);

/* ---------------- putaway conditions (spec 06 §3 "Add Condition") ---------------- */

const SLOT_LABEL: Readonly<Record<(typeof CUSTOM_FIELD_SLOTS)[number], string>> = {
  textBox1: 'text box 1',
  textBox2: 'text box 2',
  textBox3: 'text box 3',
  dropDown1: 'dropdown 1',
  dropDown2: 'dropdown 2',
  date1: 'date picker 1',
  date2: 'date picker 2',
  date3: 'date picker 3',
  toggle1: 'toggle 1',
  toggle2: 'toggle 2',
};
const slotKind = (slot: string): RuleValueKind =>
  slot.startsWith('date') ? 'date' : slot.startsWith('toggle') ? 'boolean' : 'text';

/**
 * The 10 custom-field slots of one entity as putaway condition fields, e.g.
 * `locationCustomField.date1` "Location custom field date picker 1" (facts: REQ-AI-R5-3).
 */
export function customFieldConditions(
  prefix: 'location' | 'lpType' | 'product',
  entityLabel: string,
): readonly RuleFieldDef[] {
  return CUSTOM_FIELD_SLOTS.map((slot) =>
    f(`${prefix}CustomField.${slot}`, `${entityLabel} custom field ${SLOT_LABEL[slot]}`, slotKind(slot), {
      group: `${entityLabel} custom fields`,
    }),
  );
}

const PUTAWAY_BASE_FIELDS: readonly RuleFieldDef[] = [
  f('abcCode', 'ABC code', 'enum', { options: ABC_CODES, group: 'Source location' }),
  f('aisle', 'Aisle', 'text', { group: 'Source location' }),
  f('allocatedTransferQuantity', 'Allocated transfer quantity', 'number', { group: 'Process' }),
  f('isPreventAllocation', 'Is prevent allocation', 'boolean', { group: 'Source location' }),
  f('lpCarrier', 'LP carrier', 'text', { group: 'License plate' }),
  f('isParentLpTransfer', 'Parent LP based transfer', 'boolean', { group: 'License plate' }),
  f('areaType', 'Area type', 'enum', { options: AREA_TYPES, group: 'Source location' }),
  f('client', 'Client', 'client', { group: 'Product' }),
  f('column', 'Column', 'text', { group: 'Source location' }),
  f('damageReason', 'Damage reason', 'text', { group: 'Inventory' }),
  f('expiryDate', 'Expiry date', 'date', { group: 'Inventory' }),
  f('height', 'Height', 'number', { group: 'Product' }),
  f('isReceivingProcess', 'Is receiving process', 'boolean', { group: 'Process' }),
  f('length', 'Length', 'number', { group: 'Product' }),
  f('level', 'Level', 'text', { group: 'Source location' }),
  f('location', 'Location', 'text', { group: 'Source location' }),
  f('locationGroup', 'Location group', 'lookup', { lookup: 'location_group', group: 'Source location' }),
  f('locationType', 'Location type', 'enum', { options: LOCATION_TYPES, group: 'Source location' }),
  f('locationZone', 'Location zone', 'lookup', { lookup: 'location_zone', group: 'Source location' }),
  f('lotBatchNumber', 'Lot batch number', 'text', { group: 'Inventory' }),
  f('lpType', 'LP type', 'text', { group: 'License plate' }),
  f('productGroup', 'Product group', 'lookup', { lookup: 'product_group', group: 'Product' }),
  f('productPackType', 'Product pack type', 'text', { group: 'Product' }),
  f('productType', 'Product type', 'lookup', { lookup: 'product_type', group: 'Product' }),
  f('productionDate', 'Production date', 'date', { group: 'Inventory' }),
  f('purchasePrice', 'Purchase price', 'number', { group: 'Product' }),
  f('receivingDate', 'Receiving date', 'date', { group: 'Inventory' }),
  f('replenishmentType', 'Replenishment type', 'enum', {
    options: ['Source', 'Target'],
    group: 'Source location',
  }),
  f('sku', 'SKU', 'text', { group: 'Product' }),
  f('transferQuantity', 'Transfer quantity', 'number', { group: 'Process' }),
  f('volume', 'Volume', 'number', { group: 'Product' }),
  f('weight', 'Weight', 'number', { group: 'Product' }),
  f('width', 'Width', 'number', { group: 'Product' }),
];

/** Full Logiwa putaway "If" list: 33 base fields + 30 custom-field slots, alphabetical like Logiwa. */
export const PUTAWAY_CONDITION_FIELDS: readonly RuleFieldDef[] = [
  ...PUTAWAY_BASE_FIELDS,
  ...customFieldConditions('location', 'Location'),
  ...customFieldConditions('lpType', 'LP type'),
  ...customFieldConditions('product', 'Product'),
].sort((x, y) => x.label.localeCompare(y.label, 'en', { numeric: true }));

/* ---------------- order conditions (allocation + workflows; spec 06 §4) ---------------- */

/** Values of the `precartonizationType` order fact (domain/facts.ts). */
export const PRECARTONIZATION_TYPES = ['None', 'Shipment Package', 'Own Box', 'Mixed'] as const;

const cf = (slot: string, label: string, kind: RuleValueKind) =>
  f(`customField.${slot}`, `SO custom field ${label}`, kind, { group: 'Custom fields' });

export const ORDER_CONDITION_FIELDS: readonly RuleFieldDef[] = [
  f('client', 'Client', 'client', { group: 'Order' }),
  f('warehouse', 'Warehouse', 'warehouse', { group: 'Order' }),
  f('orderType', 'Order type', 'text', { group: 'Order' }),
  f('channel', 'Channel', 'enum', { options: ORDER_CHANNELS, group: 'Order' }),
  f('store', 'Store', 'text', { group: 'Order' }),
  f('retailer', 'Retailer', 'retailer', { group: 'Order' }),
  f('shipmentPackage', 'Shipment package', 'package', { group: 'Shipping' }),
  f('priority', 'Priority', 'enum', { options: PRIORITIES, group: 'Order' }),
  f('fraud', 'Fraud', 'boolean', { group: 'Order' }),
  f('orderDate', 'Shipment order date', 'date', { group: 'Dates' }),
  f('expectedShipmentDate', 'Expected shipment date', 'date', { group: 'Dates' }),
  f('plannedShipmentDate', 'Planned shipment date', 'date', { group: 'Dates' }),
  f('carrier', 'Carrier', 'text', { group: 'Shipping' }),
  f('shipmentMethod', 'Shipment method', 'text', { group: 'Shipping' }),
  f('carrierRate', 'Carrier rate', 'number', { group: 'Shipping' }),
  f('shipAddress', 'Address line 1', 'text', { group: 'Ship to' }),
  f('shipAddress2', 'Address line 2', 'text', { group: 'Ship to' }),
  f('country', 'Country', 'text', { group: 'Ship to' }),
  f('state', 'State', 'text', { group: 'Ship to' }),
  f('city', 'City', 'text', { group: 'Ship to' }),
  f('zip', 'ZIP code', 'text', { group: 'Ship to' }),
  f('addressType', 'Address type', 'enum', { options: ADDRESS_TYPES, group: 'Ship to' }),
  f('customerName', 'Customer name', 'text', { group: 'Ship to' }),
  f('sku', 'SKU', 'text', { group: 'Lines' }),
  f('productGroup', 'Product group', 'lookup', { lookup: 'product_group', group: 'Lines' }),
  f('productType', 'Product type', 'lookup', { lookup: 'product_type', group: 'Lines' }),
  f('productPackType', 'Product pack type', 'text', { group: 'Lines' }),
  f('orderTag', 'Order tag', 'text', { group: 'Order' }),
  f('orderQuantity', 'Order quantity', 'number', { group: 'Lines' }),
  f('lineCount', 'Number of lines', 'number', { group: 'Lines' }),
  f('orderPrice', 'Order price', 'number', { group: 'Order' }),
  f('isBackOrder', 'Is back order', 'boolean', { group: 'Order' }),
  f('isGift', 'Is gift', 'boolean', { group: 'Order' }),
  f('isOversized', 'Is oversized', 'boolean', { group: 'Lines' }),
  f('isPrime', 'Is prime', 'boolean', { group: 'Order' }),
  f('status', 'Order status', 'enum', { options: SO_STATUSES, group: 'Order' }),
  // Facts: domain/facts.ts cartonFacts (partly allocated/shipped; pre-selected box; label or estimated box count).
  f('isPartial', 'Is partial', 'boolean', { group: 'Order' }),
  f('precartonizationType', 'Precartonization type', 'enum', {
    options: PRECARTONIZATION_TYPES,
    group: 'Shipping',
  }),
  f('numberOfBoxes', 'Number of boxes', 'number', { group: 'Shipping' }),
  cf('textBox1', 'text box 1', 'text'),
  cf('textBox2', 'text box 2', 'text'),
  cf('textBox3', 'text box 3', 'text'),
  cf('dropDown1', 'dropdown 1', 'text'),
  cf('dropDown2', 'dropdown 2', 'text'),
  cf('date1', 'date 1', 'date'),
  cf('date2', 'date 2', 'date'),
  cf('toggle1', 'toggle 1', 'boolean'),
  cf('toggle2', 'toggle 2', 'boolean'),
];

/* ---------------- purchase-order conditions (workflow trigger "Purchase Order Created") ---------------- */

export const PURCHASE_ORDER_CONDITION_FIELDS: readonly RuleFieldDef[] = [
  f('client', 'Client', 'client', { group: 'Purchase order' }),
  f('warehouse', 'Warehouse', 'warehouse', { group: 'Purchase order' }),
  f('poType', 'PO type', 'enum', { options: PO_TYPES, group: 'Purchase order' }),
  f('vendorName', 'Vendor', 'text', { group: 'Purchase order' }),
  f('code', 'PO code', 'text', { group: 'Purchase order' }),
  f('referenceNumber', 'Reference number', 'text', { group: 'Purchase order' }),
  f('poDate', 'PO date', 'date', { group: 'Dates' }),
  f('plannedReceivingDate', 'Planned receiving date', 'date', { group: 'Dates' }),
  f('plannedArrivalDate', 'Planned arrival date', 'date', { group: 'Dates' }),
  f('sku', 'SKU', 'text', { group: 'Lines' }),
  f('orderQuantity', 'Total quantity', 'number', { group: 'Lines' }),
  f('lineCount', 'Number of lines', 'number', { group: 'Lines' }),
  f('purchasePrice', 'Purchase price', 'number', { group: 'Lines' }),
];

/* ---------------- allocation inventory conditions (spec 06 §4 "Then*") ---------------- */

export const INVENTORY_CONDITION_FIELDS: readonly RuleFieldDef[] = [
  f('locationGroup', 'Location group', 'lookup', { lookup: 'location_group', group: 'Location' }),
  f('locationZone', 'Location zone', 'lookup', { lookup: 'location_zone', group: 'Location' }),
  f('areaType', 'Area type', 'enum', { options: AREA_TYPES, group: 'Location' }),
  f('isPreventInventorySync', 'Is prevent inventory sync', 'boolean', { group: 'Location' }),
  f('isPreventAllocation', 'Is prevent allocation', 'boolean', { group: 'Location' }),
  f('isAllowOnlyDamaged', 'Is allow only damaged', 'boolean', { group: 'Location' }),
  f('isPreventMultiClient', 'Is prevent multi client', 'boolean', { group: 'Location' }),
  f('assignedClient', 'Assigned client', 'client', { group: 'Location' }),
  f('abcCode', 'ABC code', 'enum', { options: ABC_CODES, group: 'Location' }),
  f('replenishmentType', 'Replenishment type', 'enum', { options: ['Source', 'Target'], group: 'Location' }),
  f('locationType', 'Location type', 'enum', { options: LOCATION_TYPES, group: 'Location' }),
  f('level', 'Level', 'text', { group: 'Location' }),
  f('column', 'Column', 'text', { group: 'Location' }),
  f('aisle', 'Aisle', 'text', { group: 'Location' }),
  f('location', 'Location', 'text', { group: 'Location' }),
  f('walkingPathPriority', 'Walking path priority', 'number', { group: 'Location' }),
  f('lpNumber', 'LP number', 'text', { group: 'Inventory' }),
  f('inventoryDamageReason', 'Inventory damage reason', 'text', { group: 'Inventory' }),
  f('inventoryLotBatchNumber', 'Inventory lot batch number', 'text', { group: 'Inventory' }),
  f('inventoryExpiryDate', 'Inventory expiry date', 'date', { group: 'Inventory' }),
  f('inventoryUomPackType', 'Inventory UOM pack type', 'text', { group: 'Inventory' }),
  f('inventoryPackType', 'Inventory pack type', 'text', { group: 'Inventory' }),
  f('inventoryProductionDate', 'Inventory production date', 'date', { group: 'Inventory' }),
  f('inventoryReceivingDate', 'Inventory receiving date', 'date', { group: 'Inventory' }),
  f('freeInventory', 'Free inventory', 'number', { group: 'Inventory' }),
  // Preferences (domain/allocation-preferences.ts): "Is Yes" switches them on for the rule.
  f('prioritizeSamePackType', 'Prioritize same pack type', 'boolean', { group: 'Preferences' }),
  f('prioritizeHigherPackType', 'Prioritize higher pack type', 'boolean', { group: 'Preferences' }),
  f('onlyAllocateFullLps', 'Only allocate full LPs', 'boolean', { group: 'Preferences' }),
  // Location custom-field slots (facts: domain/facts.ts bucketFacts).
  ...customFieldConditions('location', 'Location'),
];

/* ---------------- order by ---------------- */

export interface OrderByMethod {
  readonly key: string;
  readonly label: string;
}

export const PUTAWAY_ORDER_BY: readonly OrderByMethod[] = [
  { key: 'aisle', label: 'Aisle' },
  { key: 'allocatedQuantity', label: 'Allocated quantity' },
  { key: 'column', label: 'Column' },
  { key: 'level', label: 'Level' },
  { key: 'locationEmptyVolume', label: 'Location empty volume' },
  { key: 'lpCountInLocation', label: 'LP count in location' },
  { key: 'skuCountInLocation', label: 'SKU count in location' },
  { key: 'totalInventoryQuantity', label: 'Total inventory quantity' },
  { key: 'walkingPathPriority', label: 'Walking path priority' },
  { key: 'zonePriority', label: 'Zone priority' },
];

export const ALLOCATION_ORDER_BY: readonly OrderByMethod[] = [
  { key: 'aisle', label: 'Aisle' },
  { key: 'level', label: 'Level' },
  { key: 'column', label: 'Column' },
  { key: 'walkingPathPriority', label: 'Walking path priority' },
  { key: 'abcCode', label: 'ABC code' },
  { key: 'areaType', label: 'Area type' },
  // Descending puts pick faces (Picking area or replenishment target) before bulk storage.
  { key: 'isPickFace', label: 'Pick face' },
  { key: 'freeInventory', label: 'Free inventory' },
  { key: 'inventoryLotBatchNumber', label: 'Lot batch number' },
  { key: 'inventoryExpiryDate', label: 'Expiry date' },
  { key: 'inventoryProductionDate', label: 'Production date' },
  { key: 'inventoryReceivingDate', label: 'Receiving date' },
];

/* ---------------- putaway actions (38; keys match domain/putaway-actions.ts) ---------------- */

export type ActionParamKind = 'none' | 'number' | 'text' | 'enum' | 'lookup' | 'location';

export interface PutawayActionDef {
  readonly key: string;
  readonly label: string;
  readonly param: ActionParamKind;
  readonly paramLabel?: string;
  readonly options?: readonly string[];
  readonly lookup?: string;
  readonly kind: 'check' | 'suggest';
}

const a = (
  key: string,
  label: string,
  param: ActionParamKind = 'none',
  extra: Partial<PutawayActionDef> = {},
): PutawayActionDef => ({
  key,
  label,
  param,
  kind: key.startsWith('suggest') ? 'suggest' : 'check',
  ...extra,
});

export const PUTAWAY_ACTION_DEFS: readonly PutawayActionDef[] = [
  a('checkAssignedSkus', 'Check assigned SKUs'),
  a('checkDamagedLocations', 'Check damaged locations'),
  a('checkLocationCapacity', 'Check location capacity'),
  a('checkLocationCapacityType', 'Check location capacity type'),
  a('checkMaxLocationsPerSku', 'Check max locations per SKU', 'number', {
    paramLabel: 'Max locations per SKU',
  }),
  a('checkMaxSkuCount', 'Check max SKU count'),
  a('checkProductGroupLocationZoneMatch', 'Check product group & location zone match'),
  a('checkSameClient', 'Check same client'),
  a('checkSameDamagedReason', 'Check same damaged reason'),
  a('checkSameExpiryDate', 'Check same expiry date'),
  a('checkSameLotBatchNumber', 'Check same lot batch number'),
  a('checkSameProductGroup', 'Check same product group'),
  a('checkSameProductType', 'Check same product type'),
  a('checkSameProductionDate', 'Check the same production date'),
  a('checkSameReceivingDate', 'Check the same receiving date'),
  a('configureVolumetricPutaway', 'Configure volumetric putaway'),
  a('suggestSameSkuSamePackType', 'Suggest a location that has inventory of the same SKU & same pack type'),
  a(
    'suggestSelectedProductGroup',
    'Suggest a location that has inventory of the selected product group',
    'lookup',
    { lookup: 'product_group', paramLabel: 'Product group' },
  ),
  a(
    'suggestSelectedProductType',
    'Suggest a location that has inventory of the selected product type',
    'lookup',
    { lookup: 'product_type', paramLabel: 'Product type' },
  ),
  a('suggestSelectedPackType', 'Suggest a location that has inventory of this selected pack type', 'text', {
    paramLabel: 'Pack type',
  }),
  a('suggestSameSku', 'Suggest a location that has the same SKU'),
  a('suggestAllocationPrevented', 'Suggest a location where the allocation is prevented'),
  a('suggestInventorySyncPrevented', 'Suggest a location where the inventory sync to stores is prevented'),
  a('suggestAisle', 'Suggest a location with the entered aisle', 'text', { paramLabel: 'Aisle' }),
  a('suggestColumn', 'Suggest a location with the entered column', 'text', { paramLabel: 'Column' }),
  a('suggestHeight', 'Suggest a location with the entered height', 'number', { paramLabel: 'Height' }),
  a('suggestLength', 'Suggest a location with the entered length', 'number', { paramLabel: 'Length' }),
  a('suggestLevel', 'Suggest a location with the entered level', 'text', { paramLabel: 'Level' }),
  a('suggestVolume', 'Suggest a location with the entered volume', 'number', { paramLabel: 'Volume' }),
  a('suggestWidth', 'Suggest a location with the entered width', 'number', { paramLabel: 'Width' }),
  a('suggestAbcCode', 'Suggest a location with the selected ABC code', 'enum', {
    options: ABC_CODES,
    paramLabel: 'ABC code',
  }),
  a('suggestAreaType', 'Suggest a location with the selected area type', 'enum', {
    options: AREA_TYPES,
    paramLabel: 'Area type',
  }),
  a('suggestLocationGroup', 'Suggest a location with the selected location group', 'lookup', {
    lookup: 'location_group',
    paramLabel: 'Location group',
  }),
  a('suggestLocationType', 'Suggest a location with the selected location type', 'enum', {
    options: LOCATION_TYPES,
    paramLabel: 'Location type',
  }),
  a('suggestLocationZone', 'Suggest a location with the selected location zone', 'lookup', {
    lookup: 'location_zone',
    paramLabel: 'Location zone',
  }),
  a('suggestReplenishmentType', 'Suggest a location with the selected replenishment type', 'enum', {
    options: ['Source', 'Target'],
    paramLabel: 'Replenishment type',
  }),
  a('suggestEmptyLocation', 'Suggest an empty location'),
  a('suggestExactLocation', 'Suggest exactly the selected location', 'location', { paramLabel: 'Location' }),
];

const ACTION_BY_KEY = new Map(PUTAWAY_ACTION_DEFS.map((d) => [d.key, d]));
export const putawayActionDef = (key: string): PutawayActionDef | undefined => ACTION_BY_KEY.get(key);

const byKey = (list: readonly RuleFieldDef[]) => new Map(list.map((d) => [d.key, d]));
const MAPS = {
  putaway: byKey(PUTAWAY_CONDITION_FIELDS),
  order: byKey(ORDER_CONDITION_FIELDS),
  inventory: byKey(INVENTORY_CONDITION_FIELDS),
  purchaseOrder: byKey(PURCHASE_ORDER_CONDITION_FIELDS),
} as const;
export type ConditionCatalog = keyof typeof MAPS;

export const CONDITION_CATALOGS: Readonly<Record<ConditionCatalog, readonly RuleFieldDef[]>> = {
  putaway: PUTAWAY_CONDITION_FIELDS,
  order: ORDER_CONDITION_FIELDS,
  inventory: INVENTORY_CONDITION_FIELDS,
  purchaseOrder: PURCHASE_ORDER_CONDITION_FIELDS,
};

export function fieldDef(catalog: ConditionCatalog, key: string): RuleFieldDef | undefined {
  return MAPS[catalog].get(key);
}

const ORDER_BY_LABEL = new Map([...PUTAWAY_ORDER_BY, ...ALLOCATION_ORDER_BY].map((m) => [m.key, m.label]));
export const orderByLabel = (key: string): string => ORDER_BY_LABEL.get(key) ?? key;

/** Plain-text fallback summary ("If Area Type in Picking, Storage"); the UI swaps ids for names. */
/** A condition, or a nested group as "(A OR B)". */
export function describeConditionNode(
  catalog: ConditionCatalog,
  n: RuleConditionNode,
  names: (id: string) => string = (v) => v,
): string {
  if (!isConditionGroup(n)) return describeCondition(catalog, n, names);
  const inner = n.conditions
    .map((c) => describeCondition(catalog, c, names))
    .join(n.group === 'All' ? ' AND ' : ' OR ');
  return n.conditions.length > 1 ? `(${inner})` : inner;
}

/** Plain conditions in a list that may hold groups. */
export function conditionLeaves(list: readonly RuleConditionNode[]): RuleCondition[] {
  return list.flatMap((n) => (isConditionGroup(n) ? n.conditions : [n]));
}

export function describeCondition(
  catalog: ConditionCatalog,
  c: { field: string; comparator: RuleComparator; value: unknown },
  names: (id: string) => string = (v) => v,
): string {
  const def = fieldDef(catalog, c.field);
  const kind = def?.kind ?? 'text';
  const label = def?.label ?? c.field;
  const verb = comparatorLabel(kind, c.comparator);
  if (VALUELESS.has(c.comparator)) return `${label} ${verb}`;
  if (c.comparator === DATE_SPEC_COMPARATOR) return `${label} ${verb} ${describeDatePreset(c.value)}`;
  const list = Array.isArray(c.value) ? c.value : [c.value];
  const shown = list.map((v) =>
    v === null || v === '' ? 'Empty' : typeof v === 'boolean' ? (v ? 'true' : 'false') : names(String(v)),
  );
  return `${label} ${verb} ${c.comparator === 'between' ? shown.join(' and ') : shown.join(', ')}`;
}
