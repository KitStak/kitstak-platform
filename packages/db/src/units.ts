/** Core catalog identity (ME-09). A unit code never implies a conversion or pack size.
 * Only whole words in this list are case insensitive. Symbols such as mL and ML
 * and customer-defined labels remain distinct. Historical documents are snapshots. */
export const CATALOG_UNITS = [
  'each',
  'box',
  'case',
  'carton',
  'pallet',
  'piece',
  'pack',
  'pair',
  'hour',
  'day',
  'week',
  'month',
  'kilogram',
  'gram',
  'ounce',
  'pound',
  'liter',
  'meter',
] as const;
export type CatalogUnit = (typeof CATALOG_UNITS)[number];
const codes: ReadonlySet<string> = new Set(CATALOG_UNITS);
export function unitCode(value: string): string {
  const label = value.trim();
  const lower = label.toLowerCase();
  return /^[a-z]+$/i.test(label) && codes.has(lower) ? lower : label;
}
/** The warehouse uses title case for its native pack labels. */
export function warehouseUnit(value: string) {
  const code = unitCode(value);
  return codes.has(code) ? code.charAt(0).toUpperCase() + code.slice(1) : code;
}
