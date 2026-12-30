/**
 * 3PL Billing (M11): contract grid fields, contract + fee schemas and the exact
 * operation → Fee By → Charge By matrix from Logiwa (08 §Edit Billing Form). PURE.
 */
import { z } from 'zod';
import {
  BILLING_CALCULATION_TYPES,
  BILLING_FREQUENCIES,
  BILLING_OPERATION_TYPES,
  RULE_COMPARATORS,
} from '@/lib/enums';
import { requiredId, requiredText, versionField, type OrgField } from './common';

export const BILLING_GRID_KEY = 'billing-contracts';

export type OperationType = (typeof BILLING_OPERATION_TYPES)[number];
export type CalculationType = (typeof BILLING_CALCULATION_TYPES)[number];
export type Frequency = (typeof BILLING_FREQUENCIES)[number];

/** Fee pricing modes (see priceQuantity). Declared first: feeSchema uses it at module load. */
export const PRICING_MODES = ['perUnit', 'fromQuantity', 'tierBase', 'graduated', 'additionalPiece'] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

/** The fee name the form suggests for an operation ("Pick & Pack fee", "Monthly account fee"). */
export function suggestedFeeName(op: OperationType): string {
  return op === 'Recurring' ? 'Monthly account fee' : `${op} fee`;
}

/**
 * Is this fee name still one the form suggested? Then the operation may replace it, and focusing
 * the field selects it so typing replaces it instead of appending (F-94).
 */
export function isSuggestedFeeName(name: string | null | undefined): boolean {
  const current = (name ?? '').trim();
  return (
    current !== '' &&
    BILLING_OPERATION_TYPES.some((op) => current === suggestedFeeName(op) || current === `${op} fee`)
  );
}

export const OPERATION_META: Readonly<Record<OperationType, { readonly description: string }>> = {
  Shipment: { description: 'Shipped orders, labels, LPs and packages' },
  Recurring: { description: 'A flat charge each billing period, or once (setup, programming)' },
  VAS: { description: 'Value-added services logged as VAS operations' },
  'Pick & Pack': { description: 'Completed picking and packing tasks' },
  Receiving: { description: 'Received units, LPs, POs and lines' },
  Storage: { description: 'Inventory held, from daily snapshots' },
  Return: { description: 'Received returns (RMAs)' },
  'Work Order': { description: 'Kitting: kit builds and completed work orders' },
};

export const FEE_BY: Readonly<Record<OperationType, readonly string[]>> = {
  Shipment: ['Per SO', 'Per Label', 'Per LP', 'Shipment Package', 'Per Product'],
  Recurring: ['Recurring'],
  VAS: ['Operation'],
  'Pick & Pack': ['Per Picking', 'Per Packing'],
  Receiving: ['Per Product', 'Per LP', 'Per PO', 'Per SKU', 'Per Volume', 'Per Receiving Line'],
  Storage: ['Location', 'LP', 'Product', 'Total Volume', 'Parent LP'],
  Return: ['Per RMA', 'Per SO', 'Per Product', 'Per SKU'],
  'Work Order': ['Per WorkOrder', 'Per Kit', 'Per Component', 'Per Build'],
};

const PRODUCT_QTY = ['Product (UOM Quantity)', 'Product (Pack Quantity)'] as const;

/** Charge By per `${operation}|${feeBy}`. */
export const CHARGE_BY: Readonly<Record<string, readonly string[]>> = {
  'Shipment|Per SO': ['SO'],
  'Shipment|Per Label': ['Label', 'Label Cost'],
  'Shipment|Per LP': ['LP'],
  'Shipment|Shipment Package': ['Shipment Package'],
  'Shipment|Per Product': [...PRODUCT_QTY, 'SKU', 'Kit (UOM Quantity)', 'Component (UOM Quantity)'],
  'Recurring|Recurring': ['Recurring'],
  'VAS|Operation': ['Operation Value'],
  'Pick & Pack|Per Picking': [...PRODUCT_QTY, 'SO', 'SKU'],
  'Pick & Pack|Per Packing': [...PRODUCT_QTY, 'SO', 'SKU'],
  'Receiving|Per Product': [...PRODUCT_QTY],
  'Receiving|Per LP': ['LP'],
  'Receiving|Per PO': ['PO'],
  'Receiving|Per SKU': ['SKU'],
  'Receiving|Per Volume': ['Volume'],
  'Receiving|Per Receiving Line': ['Receiving Line'],
  'Storage|Location': ['Location'],
  'Storage|LP': ['LP'],
  'Storage|Product': ['Product (UOM Quantity)'],
  'Storage|Total Volume': ['Volume'],
  'Storage|Parent LP': ['Parent LP'],
  'Return|Per RMA': ['RMA'],
  'Return|Per SO': ['SO'],
  'Return|Per Product': ['Product (UOM Quantity)'],
  'Return|Per SKU': ['SKU'],
  'Work Order|Per WorkOrder': ['Work Order'],
  'Work Order|Per Kit': ['Kit (UOM Quantity)'],
  'Work Order|Per Component': ['Component (UOM Quantity)'],
  'Work Order|Per Build': ['Build', 'Kit (UOM Quantity)'],
};

/** Fee By options for an operation, narrowed by storage calculation type. */
export function feeByOptions(
  operation: OperationType | null | undefined,
  calc?: CalculationType | null,
): readonly string[] {
  if (!operation) return [];
  if (operation === 'Storage' && calc === 'Distinct Period Count') return ['Location', 'LP', 'Parent LP'];
  if (operation === 'Storage' && calc === 'Split Month Storage') return ['LP'];
  return FEE_BY[operation];
}

export function chargeByOptions(
  operation: OperationType | null | undefined,
  feeBy: string | null | undefined,
): readonly string[] {
  if (!operation || !feeBy) return [];
  return CHARGE_BY[`${operation}|${feeBy}`] ?? [];
}

/** Unit word for the price strip: "3.00 per SO". */
export function chargeUnit(chargeBy: string): string {
  if (chargeBy === 'Recurring') return 'period';
  // Legacy values ("Per Order", "Per Unit", "Per Day") would otherwise read "2.85 USD per Per Order".
  const legacy = /^per\s+(.+)$/i.exec(chargeBy.trim());
  if (legacy) return legacy[1].toLowerCase();
  return chargeBy.replace(/\s*\((UOM|Pack) Quantity\)/, '').replace('Operation Value', 'unit');
}

export const CALC_TYPE_TIPS: Readonly<Record<CalculationType, string>> = {
  'Daily Accumulation': "Charges every day's on-hand count: the sum of each daily snapshot in the period.",
  'At Peak Inventory': 'Charges the highest single-day count in the period.',
  'At Period End': 'Charges the count on the last snapshot of the period.',
  'Distinct Period Count':
    'Charges each distinct location, LP or parent LP used at any time in the period once.',
  'Average Calculation': "Charges the average daily count across the period's snapshots.",
  'Split Month Storage': 'Standard rate through the split day, alternate rate for first receipts after it.',
  'On Bill Day':
    "Charges the count on the snapshot taken on the period's first day, the contract's bill day (for example the 1st).",
};

export const SPLIT_TIPS = {
  splitDay: 'The last calendar day of the month that uses the Standard Storage Rate.',
  standardRate: 'Applies to initial receipts through the Split Day and to recurring monthly storage charges.',
  alternateRate:
    'Applies only to initial receipts after the Split Day through the end of the calendar month.',
} as const;

/* ---------------- Charge If (conditions) ---------------- */

export const CHARGE_IF_GROUPS = [
  'Receipt',
  'Location',
  'LP',
  'Product',
  'Shipment Order',
  'SO Detail',
  'Carrier',
  'Location Custom',
  'LP Type Custom',
  'Product Custom',
  'Shipment Plan Custom',
  'SO Custom',
] as const;
export type ChargeIfGroup = (typeof CHARGE_IF_GROUPS)[number];

export interface ChargeIfField {
  readonly key: string;
  readonly label: string;
  readonly group: ChargeIfGroup;
  readonly type: 'boolean' | 'text' | 'number';
  /** Offered nowhere new: the billing engine loads no fact for it, so a condition on it never matches. */
  readonly unused?: true;
}

const b = (group: ChargeIfGroup, key: string, label: string): ChargeIfField => ({
  key,
  label,
  group,
  type: 'boolean',
});
const t = (group: ChargeIfGroup, key: string, label: string): ChargeIfField => ({
  key,
  label,
  group,
  type: 'text',
});
const n = (group: ChargeIfGroup, key: string, label: string): ChargeIfField => ({
  key,
  label,
  group,
  type: 'number',
});

/** Custom-field slots (enums.CUSTOM_FIELD_SLOTS) exposed per entity as `cf.<entity>.<slot>` facts. */
export const CUSTOM_SLOT_LABELS: readonly {
  readonly slot: string;
  readonly label: string;
  readonly type: ChargeIfField['type'];
}[] = [
  { slot: 'textBox1', label: 'text box 1', type: 'text' },
  { slot: 'textBox2', label: 'text box 2', type: 'text' },
  { slot: 'textBox3', label: 'text box 3', type: 'text' },
  { slot: 'dropDown1', label: 'dropdown 1', type: 'text' },
  { slot: 'dropDown2', label: 'dropdown 2', type: 'text' },
  { slot: 'date1', label: 'date 1', type: 'text' },
  { slot: 'date2', label: 'date 2', type: 'text' },
  { slot: 'date3', label: 'date 3', type: 'text' },
  { slot: 'toggle1', label: 'toggle 1', type: 'boolean' },
  { slot: 'toggle2', label: 'toggle 2', type: 'boolean' },
];
export const CUSTOM_ENTITIES: readonly {
  readonly entity: 'location' | 'lpType' | 'product' | 'shipmentPlan' | 'so';
  readonly prefix: string;
  readonly group: ChargeIfGroup;
}[] = [
  { entity: 'location', prefix: 'Location', group: 'Location Custom' },
  { entity: 'lpType', prefix: 'LP type', group: 'LP Type Custom' },
  { entity: 'product', prefix: 'Product', group: 'Product Custom' },
  { entity: 'shipmentPlan', prefix: 'Shipment plan', group: 'Shipment Plan Custom' },
  { entity: 'so', prefix: 'SO', group: 'SO Custom' },
];
const customChargeIf: ChargeIfField[] = CUSTOM_ENTITIES.flatMap((e) =>
  CUSTOM_SLOT_LABELS.map((s) => ({
    key: `cf.${e.entity}.${s.slot}`,
    label: `${e.prefix} - custom ${s.label}`,
    group: e.group,
    type: s.type,
  })),
);

export const CHARGE_IF_FIELDS: readonly ChargeIfField[] = [
  t('Location', 'locationAreaType', 'Location - area type'),
  t('Location', 'locationColorCode', 'Location - color code'),
  b('Location', 'onlyDamaged', 'Location - only damaged items'),
  b('Location', 'onlySingleClient', 'Location - only single client'),
  b('Location', 'onlySingleLp', 'Location - only single license plate'),
  b('Location', 'onlySingleLot', 'Location - only single lot number'),
  b('Location', 'onlySingleSku', 'Location - only single SKU'),
  t('Location', 'locationGroup', 'Location group'),
  t('Location', 'locationType', 'Location type'),
  n('Location', 'locationVolume', 'Location volume'),
  t('Location', 'locationZone', 'Location zone'),
  t('LP', 'lpType', 'LP type'),
  n('LP', 'lpVolume', 'LP volume'),
  // The engine loads no LP weight fact (and lp.weight has no settled unit), so a condition on it
  // never matches. Hidden from the picker; saved conditions still load and read as not used.
  { ...n('LP', 'lpWeight', 'LP weight'), unused: true },
  b('Product', 'expiryTracking', 'Product - expiration date tracking'),
  b('Product', 'isDigital', 'Product - is digital product'),
  b('Product', 'isFoldable', 'Product - is foldable'),
  b('Product', 'isFragile', 'Product - is fragile'),
  b('Product', 'isHazmat', 'Product - is hazardous'),
  b('Product', 'isInsert', 'Product - is insert'),
  b('Product', 'isKit', 'Product - is kit item'),
  b('Product', 'isLiquid', 'Product - is liquid'),
  b('Product', 'isOversized', 'Product - is oversized'),
  b('Product', 'isPackingMaterial', 'Product - is packing material'),
  b('Product', 'isPoster', 'Product - is poster'),
  b('Product', 'isStackable', 'Product - is stackable'),
  b('Product', 'lotTracking', 'Product - lot/batch tracking'),
  b('Product', 'serialTracking', 'Product - serial number tracking'),
  t('Product', 'sku', 'Product - SKU'),
  t('Product', 'productGroup', 'Product group'),
  t('Product', 'productType', 'Product type'),
  n('Product', 'productVolume', 'Product volume'),
  n('Receipt', 'caseWeight', 'Case weight'),
  n('Product', 'productWeight', 'Product weight'),
  n('Product', 'totalVolume', 'Total volume'),
  t('Carrier', 'carrier', 'Carrier'),
  n('Carrier', 'carrierRate', 'Carrier - rate'),
  n('Carrier', 'labelCost', 'Label cost'),
  t('Carrier', 'carrierBillingType', 'Carrier billing type'),
  t('Carrier', 'shipmentMethod', 'Shipment method'),
  t('Carrier', 'shipmentPackageType', 'Shipment package type'),
  n('Shipment Order', 'nofLines', 'Number of lines'),
  t('Shipment Order', 'shipmentOrderType', 'Shipment order type'),
  t('Shipment Order', 'soStore', 'SO store'),
  t('Shipment Order', 'soChannel', 'SO channel'),
  t('Shipment Order', 'orderTag', 'Order tag'),
  t('Shipment Order', 'priority', 'Priority'),
  n('Shipment Order', 'discount', 'Discount'),
  n('Shipment Order', 'totalShippingCost', 'Total shipping cost'),
  n('Shipment Order', 'soTotalWeight', 'Total weight'),
  n('Shipment Order', 'soTotalQuantity', 'Total quantity'),
  t('Shipment Order', 'shipCountry', 'Ship to country'),
  t('Shipment Order', 'shipState', 'Ship to state'),
  b('Shipment Order', 'isGift', 'SO - is gift'),
  b('Shipment Order', 'isPrime', 'SO - is prime'),
  b('Shipment Order', 'isCustomerPickup', 'SO - is customer pickup'),
  t('SO Detail', 'lineNote1', 'SO detail - line note 1'),
  t('SO Detail', 'lineNote2', 'SO detail - line note 2'),
  t('SO Detail', 'lineNote3', 'SO detail - line note 3'),
  b('SO Detail', 'isKitComponent', 'SO detail - is kit component'),
  ...customChargeIf,
];

export const CHARGE_IF_BY_KEY: ReadonlyMap<string, ChargeIfField> = new Map(
  CHARGE_IF_FIELDS.map((f) => [f.key, f]),
);

/* ---------------- Charge If weights: entered in pounds, stored in ounces ---------------- */

/**
 * Charge If weights the engine compares against ounces: Product Weight is products.weight_oz and
 * Total Weight is shipment_orders.total_weight_oz. Saved condition values are ounces (and stay
 * ounces); the Add condition dialog takes pounds, the unit products and packages are weighed in,
 * and converts, so typing 40 means 40 lb (640 oz), never 40 oz.
 */
export const WEIGHT_CHARGE_IF: ReadonlySet<string> = new Set([
  'caseWeight',
  'productWeight',
  'soTotalWeight',
]);
export const isWeightChargeIf = (key: string): boolean => WEIGHT_CHARGE_IF.has(key);
export const OZ_PER_LB = 16;

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
/** Pounds typed in the condition dialog to the ounces a weight condition is saved in. */
export const lbToOz = (lb: number): number => round4(lb * OZ_PER_LB);
/** Saved ounces to pounds, for display. */
export const ozToLb = (oz: number): number => round4(oz / OZ_PER_LB);

/** A saved weight threshold (ounces) in both units: "2.5 lb (40 oz)". */
export function weightText(oz: number): string {
  if (!Number.isFinite(oz)) return String(oz);
  return `${ozToLb(oz)} lb (${round4(oz)} oz)`;
}

/** How a number condition value reads: weights in lb and oz, anything else as typed. */
function conditionNumberText(field: string, v: unknown): string {
  if (!isWeightChargeIf(field)) return String(v ?? '');
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? weightText(n) : String(v ?? '');
}

/** Which attribute groups have facts for each operation type (what the billing engine actually loads). */
export const CHARGE_IF_GROUPS_BY_OP: Readonly<Record<OperationType, readonly ChargeIfGroup[]>> = {
  Shipment: [
    'Shipment Order',
    'Carrier',
    'SO Detail',
    'Product',
    'SO Custom',
    'Shipment Plan Custom',
    'Product Custom',
  ],
  'Pick & Pack': [
    'Shipment Order',
    'Carrier',
    'SO Detail',
    'Product',
    'Location',
    'SO Custom',
    'Product Custom',
    'Location Custom',
  ],
  Receiving: ['Receipt', 'Product', 'Location', 'LP', 'Product Custom', 'Location Custom', 'LP Type Custom'],
  Return: ['Product', 'Location', 'LP', 'Product Custom', 'Location Custom', 'LP Type Custom'],
  Storage: ['Location', 'LP', 'Product', 'Location Custom', 'LP Type Custom', 'Product Custom'],
  'Work Order': ['Product', 'Product Custom'],
  VAS: [],
  Recurring: [],
};

/**
 * The Charge If attributes that apply to an operation, grouped in display order. Attributes the
 * engine never loads (`unused`) are left out unless `includeUnused`, so the picker never offers
 * them while fees already saved with one still validate.
 */
export function chargeIfFieldsFor(
  operation: OperationType | null | undefined,
  opts: { readonly includeUnused?: boolean } = {},
): readonly ChargeIfField[] {
  if (!operation) return [];
  return CHARGE_IF_GROUPS_BY_OP[operation].flatMap((g) =>
    CHARGE_IF_FIELDS.filter((f) => f.group === g && (opts.includeUnused || !f.unused)),
  );
}

export const COMPARATOR_LABELS: Readonly<Record<(typeof RULE_COMPARATORS)[number], string>> = {
  equals: 'Equals',
  notEquals: 'Does not equal',
  contains: 'Contains',
  notContains: 'Does not contain',
  startsWith: 'Starts with',
  endsWith: 'Ends with',
  in: 'Is any of',
  notIn: 'Is none of',
  gt: 'Greater than',
  gte: 'Greater than or equal',
  lt: 'Less than',
  lte: 'Less than or equal',
  between: 'Between',
  isEmpty: 'Is empty',
  isNotEmpty: 'Is not empty',
  dateIs: 'Is',
};

export function comparatorsFor(
  type: ChargeIfField['type'],
  key?: string,
): readonly (typeof RULE_COMPARATORS)[number][] {
  if (key && LOOKUP_CHARGE_IF.has(key)) return LOOKUP_COMPARATORS;
  if (type === 'boolean') return ['equals'];
  if (type === 'number')
    return ['equals', 'notEquals', 'gt', 'gte', 'lt', 'lte', 'between', 'isEmpty', 'isNotEmpty'];
  return [
    'equals',
    'notEquals',
    'contains',
    'notContains',
    'startsWith',
    'endsWith',
    'in',
    'notIn',
    'isEmpty',
    'isNotEmpty',
  ];
}

export function conditionText(c: {
  readonly field: string;
  readonly comparator: string;
  readonly value: unknown;
}): string {
  const def = CHARGE_IF_BY_KEY.get(c.field);
  const field = def ? (def.unused ? `${def.label} (not used by billing)` : def.label) : c.field;
  const cmp = COMPARATOR_LABELS[c.comparator as keyof typeof COMPARATOR_LABELS] ?? c.comparator;
  if (c.comparator === 'isEmpty' || c.comparator === 'isNotEmpty') return `${field} ${cmp.toLowerCase()}`;
  const value = Array.isArray(c.value)
    ? c.value.map((v) => conditionNumberText(c.field, v)).join(c.comparator === 'between' ? ' and ' : ', ')
    : typeof c.value === 'boolean'
      ? c.value
        ? 'Yes'
        : 'No'
      : conditionNumberText(c.field, c.value);
  return `${field} ${cmp.toLowerCase()} ${value}`;
}

/* ---------------- grid ---------------- */

export const BILLING_FIELDS: readonly OrgField[] = [
  { field: 'name', label: 'Billing name', type: 'text' },
  { field: 'clientId', label: 'Client', type: 'enum' },
  { field: 'warehouseId', label: 'Warehouse', type: 'enum' },
  { field: 'approvalStatus', label: 'Approval status', type: 'enum', options: ['Draft', 'Approved'] },
  { field: 'frequency', label: 'Period', type: 'enum', options: BILLING_FREQUENCIES },
  { field: 'calcStartDate', label: 'Start date', type: 'date' },
  { field: 'lastCalculatedAt', label: 'Last calculation date', type: 'date' },
  { field: 'createdAt', label: 'Create date', type: 'date' },
  { field: 'feeCount', label: 'Fees', type: 'number' },
];
/** Logiwa 3PL Billing filters: Billing Name, Client, Create Date, Period, Warehouse. */
export const BILLING_FILTER_PRESET = ['name', 'clientId', 'createdAt', 'frequency', 'warehouseId'] as const;
export const BILLING_SORT_FIELDS = [
  'name',
  'clientName',
  'approvalStatus',
  'warehouseCode',
  'calcStartDate',
  'lastCalculatedAt',
  'frequency',
  'createdByName',
  'createdAt',
  'nextPeriodStart',
  'feeCount',
] as const;
export const BILLING_SEARCH_FIELDS = ['name', 'clientName'] as const;

/* ---------------- schemas ---------------- */

/** Frequencies a contract bill day applies to: periods of whole months. */
export const BILL_DAY_FREQUENCIES: ReadonlySet<Frequency> = new Set(['Monthly', 'BiMonthly']);
export const usesBillDay = (frequency: Frequency | null | undefined): boolean =>
  Boolean(frequency && BILL_DAY_FREQUENCIES.has(frequency));

export const contractSchema = z
  .object({
    name: requiredText('Billing form name', 100),
    clientId: requiredId('Client'),
    warehouseId: requiredId('Warehouse'),
    calcStartDate: z
      .string({ error: 'Calc. start date is required' })
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Calc. start date is required'),
    frequency: z.enum(BILLING_FREQUENCIES, { error: 'Billing frequency is required' }),
    /** Day of the month each monthly period starts on (1 to 28); null keeps periods on the calc start day. */
    billDay: z
      .number({ error: 'Bill day must be a number' })
      .int('Bill day must be a whole day')
      .min(1, 'Bill day must be between 1 and 28')
      .max(28, 'Bill day must be between 1 and 28')
      .nullable()
      .optional(),
    version: versionField,
  })
  .superRefine((v, ctx) => {
    if (v.billDay && !usesBillDay(v.frequency))
      ctx.addIssue({
        code: 'custom',
        path: ['billDay'],
        message: 'A bill day applies to monthly and every-2-months billing only',
      });
  });
export type ContractInput = z.input<typeof contractSchema>;
export type ContractSave = z.output<typeof contractSchema>;

export const CONTRACT_DEFAULTS: ContractInput = {
  name: '',
  clientId: '',
  warehouseId: '',
  calcStartDate: '',
  frequency: 'Monthly',
  billDay: null,
};

const money = (label: string) =>
  z
    .number({ error: `${label} must be a number` })
    .min(0, `${label} can't be negative`)
    .max(1_000_000, `${label} is too large`);

export const tierSchema = z.object({
  fromQty: z.number({ error: 'From quantity is required' }).min(0, "Can't be negative"),
  toQty: z.number().min(0, "Can't be negative").nullable(),
  rate: money('Rate'),
});
export type TierInput = z.input<typeof tierSchema>;

const conditionValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string(), z.number()])),
]);
export const feeConditionSchema = z.object({
  field: z.string().min(1, 'Choose a Charge If field'),
  comparator: z.enum(RULE_COMPARATORS),
  value: conditionValue,
});

/** Charge By that passes each label's carrier cost through to the bill (plus an optional markup). */
export const LABEL_COST = 'Label Cost';

/** Operations whose activity belongs to an order (SO, PO, RMA, work order): "each additional piece" counts within it. */
export const ADDITIONAL_PIECE_OPERATIONS: ReadonlySet<OperationType> = new Set([
  'Shipment',
  'Pick & Pack',
  'Receiving',
  'Return',
  'Work Order',
]);

export const feeSchema = z
  .object({
    name: requiredText('Fee name', 100),
    operationType: z.enum(BILLING_OPERATION_TYPES, { error: 'Select an operation type' }),
    calculationType: z.enum(BILLING_CALCULATION_TYPES).nullable().optional(),
    feeBy: z.string({ error: 'Fee by is required' }).min(1, 'Fee by is required'),
    chargeBy: z.string({ error: 'Charge by is required' }).min(1, 'Charge by is required'),
    vasTypeId: z.string().max(64).nullable().optional(),
    useMinPrice: z.boolean().default(false),
    minPrice: money('Minimum price').nullable().optional(),
    useMaxPrice: z.boolean().default(false),
    maxPrice: money('Maximum price').nullable().optional(),
    splitDay: z.number().int().min(1).max(28).nullable().optional(),
    standardRate: money('Standard rate').nullable().optional(),
    alternateRate: money('Alternate rate').nullable().optional(),
    chargeOneTime: z.boolean().default(false),
    /** One-time fees: bill on the first bill whose period covers this day; null = the next bill. */
    chargeOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date')
      .nullable()
      .optional(),
    /** Label cost pass-through: markup percent added to each label's carrier cost. */
    markupPct: z
      .number({ error: 'Markup must be a number' })
      .min(0, "Markup can't be negative")
      .max(1000, 'Markup is too large')
      .nullable()
      .optional(),
    pricingMode: z.enum(PRICING_MODES).default('graduated'),
    conditions: z.array(feeConditionSchema).max(20).default([]),
    tiers: z.array(tierSchema).max(20).default([]),
  })
  .superRefine((f, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (f.operationType === 'Storage' && !f.calculationType)
      issue('calculationType', 'Choose a fee calculation type');
    if (!feeByOptions(f.operationType, f.calculationType ?? null).includes(f.feeBy))
      issue('feeBy', 'Choose a Fee By for this operation');
    if (!chargeByOptions(f.operationType, f.feeBy).includes(f.chargeBy))
      issue('chargeBy', 'Choose a Charge By for this Fee By');
    if (f.chargeOneTime && f.operationType !== 'Recurring')
      issue('chargeOneTime', 'Charge one time applies only to Recurring fees');
    if (f.chargeOn && !(f.operationType === 'Recurring' && f.chargeOneTime))
      issue('chargeOn', 'A charge date applies only to one-time fees');
    if (f.pricingMode === 'additionalPiece' && !ADDITIONAL_PIECE_OPERATIONS.has(f.operationType))
      issue('pricingMode', `Each additional piece doesn't apply to ${f.operationType} fees`);
    const allowed = new Set(chargeIfFieldsFor(f.operationType, { includeUnused: true }).map((x) => x.key));
    f.conditions.forEach((c, i) => {
      if (!allowed.has(c.field))
        ctx.addIssue({
          code: 'custom',
          path: ['conditions', i, 'field'],
          message: `${CHARGE_IF_BY_KEY.get(c.field)?.label ?? c.field} doesn't apply to ${f.operationType} fees`,
        });
      else if (
        (c.comparator === 'in' || c.comparator === 'notIn') &&
        (!Array.isArray(c.value) || c.value.length === 0)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['conditions', i, 'value'],
          message: `Pick at least one ${CHARGE_IF_BY_KEY.get(c.field)?.label ?? 'value'}`,
        });
    });
    if (f.operationType === 'VAS' && !f.vasTypeId) issue('vasTypeId', 'Choose the VAS type this fee charges');
    if (f.useMinPrice && (f.minPrice === null || f.minPrice === undefined))
      issue('minPrice', 'Enter the minimum price');
    if (f.useMaxPrice && (f.maxPrice === null || f.maxPrice === undefined))
      issue('maxPrice', 'Enter the maximum price');
    if (f.useMinPrice && f.useMaxPrice && (f.minPrice ?? 0) > (f.maxPrice ?? 0))
      issue('maxPrice', 'Maximum price must be at least the minimum');
    const split = f.operationType === 'Storage' && f.calculationType === 'Split Month Storage';
    if (split) {
      if (!f.splitDay) issue('splitDay', 'Split day of month is required');
      if (f.standardRate === null || f.standardRate === undefined)
        issue('standardRate', 'Standard rate is required');
      if (f.alternateRate === null || f.alternateRate === undefined)
        issue('alternateRate', 'Alternate rate is required');
      if ((f.standardRate ?? 0) <= 0 && (f.alternateRate ?? 0) <= 0)
        issue('standardRate', 'Enter a rate greater than 0');
      return;
    }
    // Label cost pass-through bills each label at its own carrier cost: no rate to validate.
    if (f.chargeBy === LABEL_COST) return;
    const tierError = validatePricing(f.pricingMode, f.tiers);
    if (tierError) issue('tiers', tierError);
    else if (f.tiers.length > 0 && f.tiers.every((t) => t.rate <= 0))
      issue('tiers', 'Enter a rate greater than 0');
  });

export type FeeInput = z.input<typeof feeSchema>;
export type FeeSave = z.output<typeof feeSchema>;

const qtyText = (n: number): string => String(Math.round(n * 10_000) / 10_000);

/** Where the charge after one that ends at `prevTo` starts: the next whole unit (99 then 100). */
export const nextTierFrom = (prevTo: number): number => Math.round((prevTo + 1) * 10_000) / 10_000;

/**
 * The boundary rule between a charge that ends at `prevTo` and the next one, which starts at
 * `from`: 'overlap' when `from` is not past `prevTo` (99 then 99), 'gap' when it starts later
 * than the next whole unit (99 then 150), null when the two meet (99 then 100, or 99 then 99.5).
 */
export function tierBoundaryIssue(prevTo: number, from: number): 'overlap' | 'gap' | null {
  if (from <= prevTo) return 'overlap';
  if (from > nextTierFrom(prevTo)) return 'gap';
  return null;
}

/**
 * Tiers never overlap and never leave a gap, and only the last may be open-ended. From and Up to
 * are both inclusive (1 to 99, 100 to 499, 500 and up), so a border quantity such as 99 or 499
 * belongs to exactly one charge. A charge must start after the previous Up to and no later than
 * the next whole unit; a fraction between them (99.5) bills at the later charge's rate. The old
 * "up to / above" form (1 to 99, then 99 to 499) is refused: it showed 99 in two charges.
 */
export function validateTiers(
  tiers: readonly { readonly fromQty: number; readonly toQty: number | null; readonly rate: number }[],
): string | null {
  if (tiers.length === 0) return 'Add at least one charge';
  for (let i = 0; i < tiers.length; i += 1) {
    const tier = tiers[i];
    if (!tier) continue;
    const prev = tiers[i - 1];
    if (tier.toQty !== null && tier.toQty < tier.fromQty)
      return `Charge ${i + 1}: Up to must be at least From`;
    if (tier.toQty === null && i < tiers.length - 1)
      return `Charge ${i + 1}: only the last charge can be open-ended`;
    if (prev && prev.toQty !== null) {
      const start = qtyText(nextTierFrom(prev.toQty));
      const boundary = tierBoundaryIssue(prev.toQty, tier.fromQty);
      if (boundary === 'overlap')
        return `Charge ${i + 1} overlaps charge ${i}: ${qtyText(Math.max(tier.fromQty, Math.min(prev.toQty, tier.toQty ?? prev.toQty)))} would fall in both. Start charge ${i + 1} at ${start}`;
      if (boundary === 'gap')
        return `Charge ${i + 1} leaves a gap after charge ${i} ends at ${qtyText(prev.toQty)}. Start charge ${i + 1} at ${start}`;
    }
  }
  return null;
}

/**
 * Exclusive lower bound of tier `i`: the previous tier's Up to, or from − 1 for the first tier.
 * Each tier covers the half-open range (floor, Up to], so neighbouring tiers never share a
 * quantity and never leave one out, whichever form the tiers were saved in.
 */
function tierFloor(
  sorted: readonly { readonly fromQty: number | null; readonly toQty: number | null }[],
  i: number,
): number {
  const prev = sorted[i - 1];
  if (prev && prev.toQty !== null) return prev.toQty;
  return Math.max(1, sorted[i]!.fromQty ?? 1) - 1;
}

/**
 * First quantity tier `i` bills, for display: what the engine charges, whatever form the card was
 * saved in. The old overlapping form (1 to 99, then 99 to 499) and a gapped card (1 to 99, then
 * 150 to 499, whose 100 to 149 the engine bills in the second charge) both read 100 to 499.
 */
function tierStart(
  sorted: readonly { readonly fromQty: number | null; readonly toQty: number | null }[],
  i: number,
): number {
  const from = Math.max(1, sorted[i]!.fromQty ?? 1);
  const prev = sorted[i - 1];
  if (!prev || prev.toQty === null) return from;
  return tierBoundaryIssue(prev.toQty, from) ? nextTierFrom(prev.toQty) : from;
}

/** Index (in from-order) of the one tier whose half-open range (floor, Up to] holds `quantity`; -1 below the first. */
export function tierIndexFor(
  quantity: number,
  tiers: readonly { readonly fromQty: number | null; readonly toQty: number | null }[],
): number {
  const sorted = [...tiers].sort((a, c) => (a.fromQty ?? 0) - (c.fromQty ?? 0));
  if (sorted.length === 0 || quantity <= tierFloor(sorted, 0)) return -1;
  const hit = sorted.findIndex(
    (t, i) => quantity > tierFloor(sorted, i) && (t.toQty === null || quantity <= t.toQty),
  );
  // Past the last closed tier (no open-ended one): the last tier keeps the overflow, as before.
  return hit === -1 ? sorted.length - 1 : hit;
}

export const FEE_DEFAULTS: FeeInput = {
  // No operation is preselected: the user must choose one explicitly (critic R4).
  name: '',
  operationType: undefined as unknown as FeeInput['operationType'],
  calculationType: null,
  feeBy: '',
  chargeBy: '',
  vasTypeId: null,
  useMinPrice: false,
  minPrice: null,
  useMaxPrice: false,
  maxPrice: null,
  chargeOneTime: false,
  chargeOn: null,
  markupPct: null,
  pricingMode: 'perUnit',
  splitDay: 15,
  standardRate: null,
  alternateRate: null,
  conditions: [],
  tiers: [{ fromQty: 1, toQty: null, rate: 0 }],
};

/** Days in the period [start, end) for a frequency, start-aligned. Pure date math on YYYY-MM-DD. */
export function periodEnd(start: string, frequency: Frequency): string {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  const addDays = (n: number) => new Date(date.getTime() + n * 86_400_000);
  const addMonths = (n: number) => new Date(Date.UTC(y, m - 1 + n, d));
  let end: Date;
  switch (frequency) {
    case 'Daily':
      end = addDays(1);
      break;
    case 'Weekly':
      end = addDays(7);
      break;
    case 'BiWeekly':
      end = addDays(14);
      break;
    case 'SemiMonthly':
      end = d < 16 ? new Date(Date.UTC(y, m - 1, 16)) : new Date(Date.UTC(y, m, 1));
      break;
    case 'BiMonthly':
      end = addMonths(2);
      break;
    default:
      end = addMonths(1);
  }
  return end.toISOString().slice(0, 10);
}

/**
 * The first bill day on or after the calc start date (YYYY-MM-DD): with bill day 1 and a start on
 * 11/30 the schedule lines up on 12/01. Without a bill day (or for non-monthly frequencies) the
 * schedule is anchored on the calc start date itself.
 */
export function billDayAnchor(calcStartDate: string, frequency: Frequency, billDay?: number | null): string {
  if (!billDay || !usesBillDay(frequency)) return calcStartDate;
  const [y, m, d] = calcStartDate.split('-').map(Number) as [number, number, number];
  const at = d <= billDay ? Date.UTC(y, m - 1, billDay) : Date.UTC(y, m, billDay);
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * The period [start, end) that contains `day` (YYYY-MM-DD), stepping from the contract start.
 * With a bill day, monthly periods run from the bill day to the day before it a month later; a
 * calc start date before the first bill day opens with a short first period that ends there
 * (11/30 then 12/01 to 12/31 for bill day 1).
 */
export function periodContaining(
  calcStartDate: string,
  frequency: Frequency,
  day: string,
  billDay?: number | null,
): { start: string; end: string } {
  const anchor = billDayAnchor(calcStartDate, frequency, billDay);
  if (anchor !== calcStartDate) {
    if (day < anchor) return { start: calcStartDate, end: anchor };
    return periodContaining(anchor, frequency, day);
  }
  let start = calcStartDate;
  if (frequency === 'Monthly' || frequency === 'BiMonthly') {
    const [sy, sm, sd] = calcStartDate.split('-').map(Number) as [number, number, number];
    const [dy, dm, dd] = day.split('-').map(Number) as [number, number, number];
    const step = frequency === 'Monthly' ? 1 : 2;
    let months = (dy - sy) * 12 + (dm - sm);
    if (dd < sd) months -= 1;
    months = Math.max(0, Math.floor(months / step) * step);
    start = new Date(Date.UTC(sy, sm - 1 + months, sd)).toISOString().slice(0, 10);
    return { start, end: periodEnd(start, frequency) };
  }
  for (let i = 0; i < 2000; i += 1) {
    const end = periodEnd(start, frequency);
    if (day < end || day < start) return { start, end };
    start = end;
  }
  return { start, end: periodEnd(start, frequency) };
}

/** The most recently closed period before `today` (what the scheduler and Calculate bill). */
export function lastClosedPeriod(
  calcStartDate: string,
  frequency: Frequency,
  today: string,
  billDay?: number | null,
): { start: string; end: string } | null {
  const current = periodContaining(calcStartDate, frequency, today, billDay);
  if (current.start <= calcStartDate) return today >= current.end ? current : null;
  const prevDay = new Date(Date.parse(`${current.start}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return periodContaining(calcStartDate, frequency, prevDay, billDay);
}

/** The contract's first period (its end is the first "next period start"). */
export function firstPeriod(
  calcStartDate: string,
  frequency: Frequency,
  billDay?: number | null,
): { start: string; end: string } {
  return billDay && usesBillDay(frequency)
    ? periodContaining(calcStartDate, frequency, calcStartDate, billDay)
    : { start: calcStartDate, end: periodEnd(calcStartDate, frequency) };
}

/** True when [start, end) is exactly one of the contract's scheduled periods. */
export function isScheduledPeriod(
  contract: {
    readonly calcStartDate: string;
    readonly frequency: Frequency;
    readonly billDay?: number | null;
  },
  period: { readonly start: string; readonly end: string },
): boolean {
  if (!contract.billDay || !usesBillDay(contract.frequency))
    return periodEnd(period.start, contract.frequency) === period.end;
  const p = periodContaining(contract.calcStartDate, contract.frequency, period.start, contract.billDay);
  return p.start === period.start && p.end === period.end;
}

/** Graduated tier pricing: each unit is charged at the rate of the tier it falls in. */
export function tieredAmount(
  quantity: number,
  tiers: readonly { readonly fromQty: number | null; readonly toQty: number | null; readonly rate: number }[],
): {
  total: number;
  parts: { fromQty: number; toQty: number | null; quantity: number; rate: number; amount: number }[];
} {
  const parts: { fromQty: number; toQty: number | null; quantity: number; rate: number; amount: number }[] =
    [];
  if (tiers.length === 0 || quantity <= 0) return { total: 0, parts };
  const sorted = [...tiers].sort((a, c) => (a.fromQty ?? 0) - (c.fromQty ?? 0));
  if (sorted.length === 1) {
    const only = sorted[0]!;
    const amount = Math.round(quantity * only.rate * 100) / 100;
    return {
      total: amount,
      parts: [{ fromQty: only.fromQty ?? 0, toQty: only.toQty, quantity, rate: only.rate, amount }],
    };
  }
  let total = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const tier = sorted[i]!;
    // Each tier covers (floor, Up to]; legacy whole-unit tiers (1–100, 101–500) get floor 100, so a
    // fractional 100.5 bills 0.5 in the second tier instead of falling in a gap.
    const floor = tierFloor(sorted, i);
    const from = tierStart(sorted, i);
    const to = tier.toQty ?? Number.POSITIVE_INFINITY;
    const qty = Math.max(0, Math.round((Math.min(quantity, to) - floor) * 10_000) / 10_000);
    if (qty <= 0) continue;
    const amount = Math.round(qty * tier.rate * 100) / 100;
    total += amount;
    parts.push({ fromQty: from, toQty: tier.toQty, quantity: qty, rate: tier.rate, amount });
  }
  return { total: Math.round(total * 100) / 100, parts };
}

/** Min/max price adjustment applied to a fee's period total. */
export function minMaxAdjust(
  total: number,
  fee: {
    readonly useMinPrice: boolean;
    readonly minPrice: number | null;
    readonly useMaxPrice: boolean;
    readonly maxPrice: number | null;
  },
): number {
  let adjusted = total;
  if (fee.useMinPrice && fee.minPrice !== null && adjusted < fee.minPrice) adjusted = fee.minPrice;
  if (fee.useMaxPrice && fee.maxPrice !== null && adjusted > fee.maxPrice) adjusted = fee.maxPrice;
  return Math.round((adjusted - total) * 100) / 100;
}

/* ---------------- Pricing modes (Logiwa "Charge": For Each Unit / From Quantity / Tier Base) ---------------- */

export const PRICING_MODE_META: Readonly<
  Record<PricingMode, { readonly title: string; readonly description: string }>
> = {
  perUnit: { title: 'For each unit', description: 'One rate for every unit in the period.' },
  fromQuantity: { title: 'From quantity', description: 'Charge only the units above a threshold.' },
  tierBase: {
    title: 'Tier base',
    description: 'All units are priced at the rate of the tier the total lands in.',
  },
  graduated: { title: 'Graduated', description: 'Each unit is priced at the rate of the range it falls in.' },
  additionalPiece: {
    title: 'Each additional piece',
    description: 'The first pieces of each order are included; each piece after them is charged.',
  },
};

/** Pieces of each order included free under "Each additional piece" (the charge starts at the next one). */
export const includedPieces = (tiers: readonly { readonly fromQty: number | null }[]): number =>
  Math.max(0, Math.max(1, tiers[0]?.fromQty ?? 2) - 1);

type PriceTier = { readonly fromQty: number | null; readonly toQty: number | null; readonly rate: number };
export interface PricePart {
  readonly fromQty: number;
  readonly toQty: number | null;
  readonly quantity: number;
  readonly rate: number;
  readonly amount: number;
}

const cents = (n: number): number => Math.round(n * 100) / 100;

/**
 * Prices a period quantity under a pricing mode:
 * - perUnit: quantity × the first rate.
 * - fromQuantity: only units from `fromQty` on are charged (qty − (from − 1)) × rate.
 * - tierBase: the tier containing the whole quantity sets one rate for every unit.
 * - graduated: tieredAmount (each unit at its own range's rate).
 */
export function priceQuantity(
  quantity: number,
  tiers: readonly PriceTier[],
  mode: PricingMode = 'graduated',
): { total: number; parts: PricePart[] } {
  if (tiers.length === 0 || quantity <= 0) return { total: 0, parts: [] };
  const sorted = [...tiers].sort((a, c) => (a.fromQty ?? 0) - (c.fromQty ?? 0));
  const first = sorted[0]!;
  if (mode === 'perUnit') {
    const amount = cents(quantity * first.rate);
    return { total: amount, parts: [{ fromQty: 1, toQty: null, quantity, rate: first.rate, amount }] };
  }
  if (mode === 'fromQuantity' || mode === 'additionalPiece') {
    // additionalPiece prices one order this way; the engine sums it order by order.
    const from = Math.max(1, first.fromQty ?? (mode === 'additionalPiece' ? 2 : 1));
    const billable = Math.max(0, Math.round((quantity - (from - 1)) * 10_000) / 10_000);
    if (billable <= 0) return { total: 0, parts: [] };
    const amount = cents(billable * first.rate);
    return {
      total: amount,
      parts: [{ fromQty: from, toQty: null, quantity: billable, rate: first.rate, amount }],
    };
  }
  if (mode === 'tierBase') {
    // The one tier whose (floor, Up to] holds the total: 99 of 1 to 99 / 100 to 499 is the first, 99.5 the second.
    const index = Math.max(0, tierIndexFor(quantity, sorted));
    const hit = sorted[index]!;
    const amount = cents(quantity * hit.rate);
    return {
      total: amount,
      parts: [{ fromQty: tierStart(sorted, index), toQty: hit.toQty, quantity, rate: hit.rate, amount }],
    };
  }
  return tieredAmount(quantity, sorted);
}

/** Human formula for the live preview: "150 × 0.25 = 37.50". */
export function priceFormula(quantity: number, tiers: readonly PriceTier[], mode: PricingMode): string {
  const { total, parts } = priceQuantity(quantity, tiers, mode);
  if (parts.length === 0)
    return mode === 'fromQuantity'
      ? `Below the threshold: nothing charged`
      : mode === 'additionalPiece'
        ? 'All pieces included: nothing charged'
        : 'Nothing charged';
  const rate = (r: number) => r.toFixed((r * 100) % 1 ? 4 : 2);
  if (mode === 'fromQuantity')
    return `${quantity} − ${parts[0]!.fromQty - 1} free = ${parts[0]!.quantity} × ${rate(parts[0]!.rate)} = ${total.toFixed(2)}`;
  if (mode === 'additionalPiece')
    return `${quantity} in one order − ${parts[0]!.fromQty - 1} included = ${parts[0]!.quantity} × ${rate(parts[0]!.rate)} = ${total.toFixed(2)}`;
  if (mode === 'tierBase')
    return `${quantity} lands in ${parts[0]!.fromQty} to ${parts[0]!.toQty ?? '∞'}: ${quantity} × ${rate(parts[0]!.rate)} = ${total.toFixed(2)}`;
  return `${parts.map((p) => `${p.quantity} × ${rate(p.rate)}`).join(' + ')} = ${total.toFixed(2)}`;
}

/** Mode-specific tier rules (on top of validateTiers for the ranged modes). */
export function validatePricing(
  mode: PricingMode,
  tiers: readonly { readonly fromQty: number; readonly toQty: number | null; readonly rate: number }[],
): string | null {
  if (tiers.length === 0) return 'Add a rate';
  if (mode === 'perUnit') return tiers.length === 1 ? null : 'For each unit uses a single rate';
  if (mode === 'additionalPiece') {
    if (tiers.length !== 1) return 'Each additional piece uses a single rate';
    return (tiers[0]?.fromQty ?? 0) >= 2 ? null : 'Include at least 1 piece per order';
  }
  if (mode === 'fromQuantity') {
    if (tiers.length !== 1) return 'From quantity uses a single threshold and rate';
    return (tiers[0]?.fromQty ?? 0) >= 1 ? null : 'Charge from quantity must be 1 or more';
  }
  return validateTiers(tiers);
}

/* ---------------- Reserved fee flags (Charge One Time, pricing mode) ---------------- */

/** Stored as reserved conditions on the fee row until billing_fees gets its own columns (REQ R2-1, R2-8). */
export const ONE_TIME_FIELD = '__chargeOneTime';
export const PRICING_FIELD = '__pricingMode';
const isReserved = (field: string): boolean => field.startsWith('__');

export function withOneTime<C extends { readonly field: string }>(
  conditions: readonly C[],
  oneTime: boolean,
  pricingMode?: PricingMode,
): (C | { field: string; comparator: 'equals'; value: true | string })[] {
  const rest: (C | { field: string; comparator: 'equals'; value: true | string })[] = conditions.filter(
    (c) => !isReserved(c.field),
  );
  if (oneTime) rest.push({ field: ONE_TIME_FIELD, comparator: 'equals', value: true });
  if (pricingMode && pricingMode !== 'graduated')
    rest.push({ field: PRICING_FIELD, comparator: 'equals', value: pricingMode });
  return rest;
}

export function splitOneTime<C extends { readonly field: string }>(
  conditions: readonly C[] | null | undefined,
): { chargeOneTime: boolean; pricingMode: PricingMode; conditions: C[] } {
  const list = conditions ?? [];
  const mode = (list.find((c) => c.field === PRICING_FIELD) as { value?: unknown } | undefined)?.value;
  return {
    chargeOneTime: list.some((c) => c.field === ONE_TIME_FIELD),
    pricingMode: (PRICING_MODES as readonly unknown[]).includes(mode) ? (mode as PricingMode) : 'graduated',
    conditions: list.filter((c) => !isReserved(c.field)),
  };
}

/* ---------------- Charge If coverage across a fee family ---------------- */

type CoverageCondition = { readonly field: string; readonly comparator: string; readonly value: unknown };

/** The fields that make fees one family: they bill the same activity, split only by their Charge If. */
export interface CoverageFee {
  readonly name: string;
  readonly operationType: string;
  readonly calculationType?: string | null;
  readonly feeBy: string;
  readonly chargeBy: string;
  readonly vasTypeId?: string | null;
  readonly conditions: readonly CoverageCondition[];
}

interface NumRange {
  readonly lo: number;
  readonly loInc: boolean;
  readonly hi: number;
  readonly hiInc: boolean;
}

const RANGE_COMPARATORS: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte', 'between']);
const ALL_NUMBERS: NumRange = {
  lo: Number.NEGATIVE_INFINITY,
  loInc: false,
  hi: Number.POSITIVE_INFINITY,
  hiInc: false,
};

const finite = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

function intersect(a: NumRange, b: NumRange): NumRange {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  return {
    lo,
    loInc: (a.lo !== lo || a.loInc) && (b.lo !== lo || b.loInc),
    hi,
    hiInc: (a.hi !== hi || a.hiInc) && (b.hi !== hi || b.hiInc),
  };
}

/** The numeric range a fee's threshold conditions select, when they all test one field; null otherwise. */
function thresholdRange(conds: readonly CoverageCondition[]): { field: string; range: NumRange } | null {
  const field = conds[0]?.field;
  if (field === undefined || conds.some((c) => c.field !== field)) return null;
  let range = ALL_NUMBERS;
  for (const c of conds) {
    const list: readonly unknown[] = Array.isArray(c.value) ? c.value : [c.value];
    const v = finite(list[0]);
    if (v === null) return null;
    let next: NumRange;
    if (c.comparator === 'between') {
      const hi = finite(list[1]);
      if (hi === null) return null;
      next = { lo: v, loInc: true, hi, hiInc: true };
    } else if (c.comparator === 'gt' || c.comparator === 'gte')
      next = { ...ALL_NUMBERS, lo: v, loInc: c.comparator === 'gte' };
    else next = { ...ALL_NUMBERS, hi: v, hiInc: c.comparator === 'lte' };
    range = intersect(range, next);
  }
  return { field, range };
}

const canonicalCondition = (c: CoverageCondition): string =>
  `${c.field}|${c.comparator}|${JSON.stringify(Array.isArray(c.value) ? c.value.map(String).sort() : c.value)}`;

/** A fee's family key and threshold range, or null when its Charge If is not a one-field threshold. */
function coverageKey(x: CoverageFee): { key: string; field: string; range: NumRange } | null {
  const found = thresholdRange(x.conditions.filter((c) => RANGE_COMPARATORS.has(c.comparator)));
  if (!found) return null;
  const rest = x.conditions
    .filter((c) => !RANGE_COMPARATORS.has(c.comparator))
    .map(canonicalCondition)
    .sort()
    .join('&');
  const family = [x.operationType, x.calculationType ?? '', x.feeBy, x.chargeBy, x.vasTypeId ?? ''];
  return { key: `${family.join('|')}#${rest}#${found.field}`, ...found };
}

/** A threshold in a warning: weights in lb and oz, anything else as a plain number. */
const thresholdText = (field: string, n: number): string =>
  isWeightChargeIf(field) ? weightText(n) : qtyText(n);

/** Gap and double-match warnings for one family's threshold ranges on `field`. */
function familyWarnings(members: readonly (NumRange & { name: string })[], field: string): string[] {
  const group = [...members].sort((a, c) => a.lo - c.lo || Number(c.loInc) - Number(a.loInc));
  if (group.length < 2) return [];
  const label = CHARGE_IF_BY_KEY.get(field)?.label ?? field;
  const v = (n: number) => thresholdText(field, n);
  const out: string[] = [];
  for (let i = 0; i < group.length; i += 1)
    for (let j = i + 1; j < group.length; j += 1) {
      const a = group[i]!;
      const c = group[j]!;
      const both = intersect(a, c);
      if (both.lo < both.hi)
        out.push(
          `${label} from ${v(both.lo)} to ${v(both.hi)} matches both "${a.name}" and "${c.name}", so it is billed twice.`,
        );
      else if (both.lo === both.hi && both.loInc && both.hiInc)
        out.push(
          `${label} of exactly ${v(both.lo)} matches both "${a.name}" and "${c.name}", so it is billed twice.`,
        );
    }
  let reach = group[0]!;
  for (const next of group.slice(1)) {
    if (next.lo === reach.hi && !next.loInc && !reach.hiInc)
      out.push(
        `${label} of exactly ${v(next.lo)} matches neither "${reach.name}" nor "${next.name}", so it is not billed.`,
      );
    else if (next.lo > reach.hi)
      out.push(
        `${label} between ${v(reach.hi)} and ${v(next.lo)} matches neither "${reach.name}" nor "${next.name}", so it is not billed.`,
      );
    if (next.hi > reach.hi || (next.hi === reach.hi && next.hiInc)) reach = next;
  }
  return out;
}

/**
 * Warnings for fees of one family (same operation, calculation, Fee By, Charge By and VAS type)
 * whose Charge If differs only in thresholds on one number field. "Weight < 2.5 lb" next to
 * "Weight > 2.5 lb" bills a 2.5 lb case under neither fee; "<=" next to ">=" bills it twice.
 * Only gaps between the family's lowest and highest ranges are reported, and only for the
 * family `fee` belongs to. Fees whose other conditions differ are not compared (not detectable).
 */
export function conditionCoverageWarnings(fee: CoverageFee, siblings: readonly CoverageFee[]): string[] {
  const own = coverageKey(fee);
  if (!own) return [];
  const group: (NumRange & { name: string })[] = [];
  for (const x of [fee, ...siblings]) {
    const k = coverageKey(x);
    if (k?.key === own.key) group.push({ name: x.name, ...k.range });
  }
  return familyWarnings(group, own.field);
}

/** One fee family of a rate card: the fees it holds and its Charge If gap / double-match warnings. */
export interface CoverageFamily {
  readonly field: string;
  readonly label: string;
  readonly fees: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Every family of two or more fees in one rate card, with the same warnings saving a fee shows
 * (conditionCoverageWarnings), each family once. For audits of saved rate cards.
 */
export function coverageFamilies(fees: readonly CoverageFee[]): CoverageFamily[] {
  const groups = new Map<string, { field: string; members: (NumRange & { name: string })[] }>();
  for (const x of fees) {
    const k = coverageKey(x);
    if (!k) continue;
    const group = groups.get(k.key) ?? { field: k.field, members: [] };
    group.members.push({ name: x.name, ...k.range });
    groups.set(k.key, group);
  }
  return [...groups.values()]
    .filter((g) => g.members.length > 1)
    .map((g) => ({
      field: g.field,
      label: CHARGE_IF_BY_KEY.get(g.field)?.label ?? g.field,
      fees: g.members.map((m) => m.name),
      warnings: familyWarnings(g.members, g.field),
    }));
}

/* ---------------- Charge If value pickers ---------------- */

/** Attributes whose values come from master data / activity: a multi-select with Is any of / Is none of / empty. */
export const LOOKUP_CHARGE_IF = new Set([
  'carrier',
  'carrierBillingType',
  'shipmentMethod',
  'shipmentPackageType',
  'shipmentOrderType',
  'soStore',
  'soChannel',
  'orderTag',
  'priority',
  'shipCountry',
  'shipState',
  'locationAreaType',
  'locationType',
  'locationZone',
  'locationGroup',
  'lpType',
  'productType',
  'productGroup',
]);
export const isLookupChargeIf = (key: string): boolean => LOOKUP_CHARGE_IF.has(key);
export const LOOKUP_COMPARATORS = ['in', 'notIn', 'isEmpty', 'isNotEmpty'] as const;

/* ---------------- periods ---------------- */

/** Inclusive last calendar day of a [start, end) period. */
export const lastDayOf = (endExclusive: string): string =>
  new Date(Date.parse(`${endExclusive}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Today's calendar date (YYYY-MM-DD) in an IANA time zone; falls back to UTC on a bad zone. */
export function todayIn(timeZone: string | null | undefined, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** True when [aStart, aEnd] and [bStart, bEnd] (inclusive YYYY-MM-DD) share a day. */
export const periodsOverlap = (aStart: string, aEnd: string, bStart: string, bEnd: string): boolean =>
  aStart <= bEnd && bStart <= aEnd;

/** Calendar-day strings (YYYY-MM-DD) read at local noon, so a user's date pattern never shifts them a day in negative-offset time zones. */
export const dayValue = (ymd: string | null | undefined): Date | null =>
  ymd ? new Date(`${ymd.slice(0, 10)}T12:00:00`) : null;
