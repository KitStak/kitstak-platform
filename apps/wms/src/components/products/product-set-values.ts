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
