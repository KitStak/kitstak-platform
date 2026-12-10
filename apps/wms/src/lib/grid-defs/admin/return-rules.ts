/**
 * Return Process settings (M14 Data Setup › Return Process). PURE.
 * Eight account-wide Return Parameters (Logiwa parity) that M04 return receiving enforces.
 * Stored on `company_settings.defaults.returnRules`; RMA codes use the `rma` code sequence.
 */
import { z } from 'zod';

export const RETURN_RULE_KEYS = [
  'expiryDateMatch',
  'productionDateMatch',
  'lotNumberMatch',
  'serialNumberMatch',
  'packTypeMatch',
  'preventUnspecifiedSku',
  'preventExceedingShippedQty',
  'allowAlternateWarehouse',
] as const;

export type ReturnRuleKey = (typeof RETURN_RULE_KEYS)[number];
export type ReturnRules = Readonly<Record<ReturnRuleKey, boolean>>;

export interface ReturnRuleDef {
  readonly key: ReturnRuleKey;
  readonly label: string;
  readonly description: string;
  readonly group: 'match' | 'limits';
}

export const RETURN_RULE_DEFS: readonly ReturnRuleDef[] = [
  {
    key: 'expiryDateMatch',
    group: 'match',
    label: 'Expiry date match',
    description: 'Accept a return only with an expiry date that was shipped on the order.',
  },
  {
    key: 'productionDateMatch',
    group: 'match',
    label: 'Production date match',
    description: 'Accept a return only with a production date that was shipped on the order.',
  },
  {
    key: 'lotNumberMatch',
    group: 'match',
    label: 'Lot / batch number match',
    description: 'Accept a return only with a lot or batch number that was shipped on the order.',
  },
  {
    key: 'serialNumberMatch',
    group: 'match',
    label: 'Serial number match',
    description: 'Accept a return only for serial numbers that were shipped on the order.',
  },
  {
    key: 'packTypeMatch',
    group: 'match',
    label: 'Pack type match',
    description: 'Accept a return only in the pack type it was shipped in.',
  },
  {
    key: 'preventUnspecifiedSku',
    group: 'limits',
    label: 'Prevent unspecified SKU returns',
    description: 'Return only SKUs that were shipped on the order.',
  },
  {
    key: 'preventExceedingShippedQty',
    group: 'limits',
    label: 'Prevent exceeding shipped quantity',
    description: 'Block returning more units of a SKU than were shipped.',
  },
  {
    key: 'allowAlternateWarehouse',
    group: 'limits',
    label: 'Enable returns to alternate warehouses',
    description: 'Allow returns into a warehouse different from the one the order shipped from.',
  },
];

/** Logiwa ships every parameter switched on. */
export const DEFAULT_RETURN_RULES: ReturnRules = Object.fromEntries(
  RETURN_RULE_KEYS.map((k) => [k, true]),
) as ReturnRules;

export const returnRulesShape = Object.fromEntries(RETURN_RULE_KEYS.map((k) => [k, z.boolean()])) as Record<
  ReturnRuleKey,
  z.ZodBoolean
>;

export const returnRulesSchema = z.object({
  ...returnRulesShape,
  version: z.number().int().min(0).optional(),
});
export type ReturnRulesInput = z.output<typeof returnRulesSchema>;

/** Stored JSON → full rule set (unknown keys dropped, missing keys take the default). */
export function normalizeReturnRules(raw: unknown): ReturnRules {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    RETURN_RULE_KEYS.map((k) => [k, typeof obj[k] === 'boolean' ? obj[k] : DEFAULT_RETURN_RULES[k]]),
  ) as ReturnRules;
}

/** Change-log friendly view: "Expiry date match: On". */
export function returnRulesView(rules: ReturnRules): Record<string, string> {
  return Object.fromEntries(RETURN_RULE_DEFS.map((d) => [d.label, rules[d.key] ? 'On' : 'Off']));
}

export function countOn(rules: ReturnRules): number {
  return RETURN_RULE_KEYS.filter((k) => rules[k]).length;
}

/**
 * One switch flipped on the Return Process page: the full rule set to save right away, the request
 * body (with the version it was read at) and the toast that confirms it. Each switch saves on
 * change, so a toggle can never look changed without being saved.
 */
export function toggleReturnRule(
  rules: ReturnRules,
  version: number,
  key: ReturnRuleKey,
  on: boolean,
): { readonly rules: ReturnRules; readonly body: ReturnRulesInput; readonly toast: string } {
  const label = RETURN_RULE_DEFS.find((d) => d.key === key)?.label ?? key;
  const next: ReturnRules = { ...rules, [key]: on };
  return { rules: next, body: { ...next, version }, toast: `${label} turned ${on ? 'on' : 'off'}` };
}

/* ---------------- enforcement helper for M04 return receiving ---------------- */

export interface ShippedLine {
  readonly productId: string;
  readonly qty: number;
  readonly lot?: string | null;
  readonly expiryDate?: string | null;
  readonly productionDate?: string | null;
  readonly packTypeId?: string | null;
  readonly serials?: readonly string[];
}

export interface ReturnedLine {
  readonly productId: string;
  readonly qty: number;
  readonly lot?: string | null;
  readonly expiryDate?: string | null;
  readonly productionDate?: string | null;
  readonly packTypeId?: string | null;
  readonly serials?: readonly string[];
  /** Units already returned against this SKU on earlier receipts (in units, not packs). */
  readonly alreadyReturned?: number;
  /** Units in one pack of the returned pack type (1 when unknown). `qty` × this = units returned. */
  readonly unitsPerPack?: number;
}

/**
 * Units in one pack of each pack type of the SKU, keyed by lower-case pack type name
 * (the product's pack types plus its primary unit at 1). A pack type missing here is unknown.
 */
export type PackUnits = ReadonlyMap<string, number>;

export interface ReturnViolation {
  readonly rule: ReturnRuleKey;
  readonly message: string;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * Checks one returned line against what shipped and the active rules.
 * `warehouseMismatch` = the receiving warehouse differs from the shipping warehouse.
 * Returns every violation (empty = accepted). Pure, so M04 and tests share it.
 */
export function checkReturnLine(
  rules: ReturnRules,
  shipped: readonly ShippedLine[],
  line: ReturnedLine,
  opts: { readonly warehouseMismatch?: boolean; readonly packUnits?: PackUnits } = {},
): ReturnViolation[] {
  const out: ReturnViolation[] = [];
  if (opts.warehouseMismatch && !rules.allowAlternateWarehouse)
    out.push({
      rule: 'allowAlternateWarehouse',
      message: 'Returns must be received in the warehouse the order shipped from',
    });
  const forSku = shipped.filter((s) => s.productId === line.productId);
  if (forSku.length === 0) {
    if (rules.preventUnspecifiedSku)
      out.push({ rule: 'preventUnspecifiedSku', message: 'This SKU was not shipped on the order' });
    return out;
  }
  const shippedQty = forSku.reduce((sum, s) => sum + s.qty, 0);
  // Compared in units, so a case returned as eaches (or the other way round) counts what it holds.
  const per = line.unitsPerPack && line.unitsPerPack > 0 ? line.unitsPerPack : 1;
  if (rules.preventExceedingShippedQty && (line.alreadyReturned ?? 0) + line.qty * per > shippedQty) {
    out.push({
      rule: 'preventExceedingShippedQty',
      message: `Only ${Math.max(shippedQty - (line.alreadyReturned ?? 0), 0)} more can be returned (shipped ${shippedQty})`,
    });
  }
  const attr = (
    rule: ReturnRuleKey,
    key: 'lot' | 'expiryDate' | 'productionDate' | 'packTypeId',
    label: string,
  ) => {
    if (!rules[rule] || !line[key]) return;
    if (!forSku.some((s) => same(s[key], line[key])))
      out.push({ rule, message: `${label} ${line[key]} was not shipped on the order` });
  };
  attr('lotNumberMatch', 'lot', 'Lot');
  attr('expiryDateMatch', 'expiryDate', 'Expiry date');
  attr('productionDateMatch', 'productionDate', 'Production date');
  if (
    rules.packTypeMatch &&
    line.packTypeId &&
    !forSku.some((s) => same(s.packTypeId, line.packTypeId)) &&
    !fitsShippedPack(line.packTypeId, forSku, opts.packUnits)
  )
    out.push({ rule: 'packTypeMatch', message: `Pack type ${line.packTypeId} was not shipped on the order` });
  if (rules.serialNumberMatch && line.serials?.length) {
    const shippedSerials = new Set(forSku.flatMap((s) => s.serials ?? []).map((x) => x.trim().toLowerCase()));
    const unknown = line.serials.filter((x) => !shippedSerials.has(x.trim().toLowerCase()));
    if (unknown.length)
      out.push({
        rule: 'serialNumberMatch',
        message: `Serial ${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ` +${unknown.length - 3}` : ''} was not shipped on the order`,
      });
  }
  return out;
}

/**
 * A returned pack type that did not ship still matches when it is a smaller (or equal) pack of the
 * same SKU than one that shipped: a case shipped can come back as eaches or inner packs. Both pack
 * types must be known for the SKU; the unit count is held by the quantity rule.
 */
export function fitsShippedPack(
  packType: string,
  shipped: readonly Pick<ShippedLine, 'packTypeId'>[],
  packUnits: PackUnits | undefined,
): boolean {
  if (!packUnits) return false;
  const units = packUnits.get(packType.trim().toLowerCase());
  if (!units) return false;
  return shipped.some((s) => {
    const shippedUnits = s.packTypeId ? packUnits.get(s.packTypeId.trim().toLowerCase()) : undefined;
    return shippedUnits !== undefined && units <= shippedUnits;
  });
}
