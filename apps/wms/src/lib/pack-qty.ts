/**
 * Quantities labelled with their pack type (F-19), so a count of cases never reads as "units"
 * (PURE, unit tested). "2,400 Case", "2,400 Case, 30 Each", "359 Case + 4 Each".
 */

export interface PackQty {
  readonly packType: string;
  readonly qty: number;
}

const nf = new Intl.NumberFormat('en-US');

/** Pack type to show when a row has none. */
export const FALLBACK_PACK = 'Each';

/** "2,400 Case". */
export function formatPackQty(qty: number, packType: string | null | undefined): string {
  return `${nf.format(qty)} ${packType?.trim() || FALLBACK_PACK}`;
}

/** Totals per pack type, in the order each pack type first appears; zero totals are dropped. */
export function sumByPack(
  rows: Iterable<{ readonly packType?: string | null; readonly qty: number }>,
): PackQty[] {
  const totals = new Map<string, number>();
  for (const r of rows) {
    const pack = r.packType?.trim() || FALLBACK_PACK;
    totals.set(pack, (totals.get(pack) ?? 0) + (Number.isFinite(r.qty) ? r.qty : 0));
  }
  return [...totals].filter(([, qty]) => qty !== 0).map(([packType, qty]) => ({ packType, qty }));
}

/** "2,400 Case, 30 Each"; `empty` when there is nothing (default "0"). */
export function formatPackTotals(totals: readonly PackQty[], empty = '0'): string {
  return totals.length ? totals.map((t) => formatPackQty(t.qty, t.packType)).join(', ') : empty;
}

/**
 * Units stored in a bucket of `packType` (inventory counts units of the product's base unit),
 * split into whole packs and the rest: 2,880 units of Case (12 per case) is "240 Case";
 * 2,884 is "240 Case + 4 Each". A pack of 1 unit (or the base unit itself) is just "2,880 Each".
 */
export function packBreakdown(
  units: number,
  packType: string | null | undefined,
  unitsPerPack: number | null | undefined,
  baseUnit: string | null | undefined = FALLBACK_PACK,
): string {
  const base = baseUnit?.trim() || FALLBACK_PACK;
  const pack = packType?.trim() || base;
  const per = unitsPerPack && unitsPerPack > 1 ? Math.floor(unitsPerPack) : 1;
  if (per === 1 || pack === base) return formatPackQty(units, per === 1 ? pack : base);
  const packs = Math.trunc(units / per);
  const rest = units - packs * per;
  if (packs === 0) return formatPackQty(rest, base);
  return rest === 0
    ? formatPackQty(packs, pack)
    : `${formatPackQty(packs, pack)} + ${formatPackQty(rest, base)}`;
}

/**
 * Totals of unit buckets per pack type (each group: its pack, units per pack, base unit and
 * units), in whole packs plus loose base units: "240 Case, 4 Each".
 */
export function unitTotalsByPack(
  groups: readonly {
    readonly packType: string | null;
    readonly unitsPerPack: number | null;
    readonly baseUnit: string | null;
    readonly units: number;
  }[],
): PackQty[] {
  const parts: { packType: string; qty: number }[] = [];
  for (const g of groups) {
    const base = g.baseUnit?.trim() || FALLBACK_PACK;
    const pack = g.packType?.trim() || base;
    const per = g.unitsPerPack && g.unitsPerPack > 1 ? Math.floor(g.unitsPerPack) : 1;
    if (per === 1 || pack === base) {
      parts.push({ packType: per === 1 ? pack : base, qty: g.units });
      continue;
    }
    const packs = Math.trunc(g.units / per);
    if (packs) parts.push({ packType: pack, qty: packs });
    if (g.units - packs * per) parts.push({ packType: base, qty: g.units - packs * per });
  }
  return sumByPack(parts);
}
