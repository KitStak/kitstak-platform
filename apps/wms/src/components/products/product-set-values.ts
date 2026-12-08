/**
 * What the product page draws: only values someone set (docs/design/UI-NOISE.md rules 2 and 4).
 * Editing still reaches every field. Pure.
 */
import type * as React from 'react';
import type { KvItem } from '@/components/shared/kv-list';

export interface ProductStat {
  readonly label: string;
  readonly value: number;
  readonly caption?: string;
  readonly explain?: React.ReactNode;
}

/** Stock figures that are not 0. A negative ATP is a figure people must see, so it stays. */
export function shownStats(stats: readonly ProductStat[]): ProductStat[] {
  return stats.filter((stat) => stat.value !== 0);
}

const UNSET: readonly unknown[] = [null, undefined, '', false, 'None', 'Off'];

/** Key/value rows with a real value. */
export function setItems(items: readonly KvItem[]): KvItem[] {
  return items.filter((item) => !UNSET.includes(item.value));
}

/** A formatted number, or null for 0 (the default nobody typed). */
export function nonZero<T>(value: number | null | undefined, format: (value: number) => T): T | null {
  return value ? format(value) : null;
}

/** "10.00 × 8.00 × 4.00 in", or null while every side is still 0 (nobody measured it yet). */
export function dimensionsText(
  length: number | null | undefined,
  width: number | null | undefined,
  height: number | null | undefined,
  unit: string,
): string | null {
  if (![length, width, height].some((d) => (d ?? 0) > 0)) return null;
  const n = (v: number | null | undefined) => (v ?? 0).toFixed(2);
  return `${n(length)} × ${n(width)} × ${n(height)} ${unit.toLowerCase()}`;
}
