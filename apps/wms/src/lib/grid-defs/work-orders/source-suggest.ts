/**
 * Source suggestion for "without picking" work order components (Auto-assign all sources).
 * Storage and reserve stock comes first, pick faces after it, and locations holding stock
 * allocated to open orders last, so building kits does not drain the pick faces open orders
 * rely on (fix list F-16). Within a tier: earliest expiry first (no expiry last), then earliest
 * production date, then the server's bucket order (FIFO by receipt). Prefer the first bucket of
 * the best tier that covers the whole quantity; if none does, fill in that order. Free stock
 * never includes allocated units. Buckets in a location that an open count plan locks
 * (`lockedBy`), or that is locked or flagged "prevent allocation" (`blocked`), are never
 * suggested.
 */
export interface SuggestBucket {
  readonly id: string;
  readonly expiryDate: string | null;
  readonly productionDate: string | null;
  readonly freeQty: number;
  /** Code of the count plan that locks the bucket's location, if any. */
  readonly lockedBy?: string | null;
  /** The location is a pick face (Picking area, or a replenishment target). */
  readonly pickFace?: boolean;
  /** The location holds stock allocated to open shipment orders. */
  readonly heldForOrders?: boolean;
  /** The location is locked or flagged "prevent allocation": never auto-assigned. */
  readonly blocked?: boolean;
}

/** Location fields that decide whether it is a pick face. */
export interface PickFaceFacts {
  readonly areaType?: string | null;
  readonly type?: string | null;
  readonly replenishmentType?: string | null;
}

/** A pick face: a Picking area location (legacy role Picking without an area type) or a replenishment target. */
export function isPickFace(loc: PickFaceFacts): boolean {
  if (loc.replenishmentType === 'Target') return true;
  if (loc.areaType) return loc.areaType === 'Picking';
  return loc.type === 'Picking';
}

/** 0 storage, 1 storage holding order stock, 2 pick face, 3 pick face holding order stock. */
export const sourceTier = (b: Pick<SuggestBucket, 'pickFace' | 'heldForOrders'>): number =>
  (b.pickFace ? 2 : 0) + (b.heldForOrders ? 1 : 0);

const key = (v: string | null): string => (v ? v.slice(0, 10) : '9999-12-31');

export function fefoOrder<B extends SuggestBucket>(buckets: readonly B[]): B[] {
  return buckets
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => b.freeQty > 0 && !b.lockedBy && !b.blocked)
    .sort(
      (x, y) =>
        sourceTier(x.b) - sourceTier(y.b) ||
        key(x.b.expiryDate).localeCompare(key(y.b.expiryDate)) ||
        key(x.b.productionDate).localeCompare(key(y.b.productionDate)) ||
        x.i - y.i,
    )
    .map(({ b }) => b);
}

export function suggestSource<B extends SuggestBucket>(buckets: readonly B[], need: number): B | null {
  const ordered = fefoOrder(buckets);
  if (ordered.length === 0) return null;
  const covering = coveringBucket(ordered, need);
  if (covering) return covering;
  return ordered.reduce((best, b) => (b.freeQty > best.freeQty ? b : best));
}

/** The first bucket covering `need` in the best tier that has stock (a pick face never beats storage). */
function coveringBucket<B extends SuggestBucket>(ordered: readonly B[], need: number): B | undefined {
  const best = ordered.length ? sourceTier(ordered[0]) : 0;
  return ordered.find((b) => b.freeQty >= need && sourceTier(b) === best);
}

export interface PlannedSource<B> {
  readonly bucket: B;
  readonly qty: number;
}

/**
 * FEFO/FIFO fill across buckets: one bucket when it covers `need` (the suggestion above), else
 * buckets in FEFO order, each taking what it has, until the need is met. `shortQty` is what no
 * usable bucket could cover (0 when the plan is complete).
 */
export function planSources<B extends SuggestBucket>(
  buckets: readonly B[],
  need: number,
): { readonly lines: readonly PlannedSource<B>[]; readonly shortQty: number } {
  if (need <= 0) return { lines: [], shortQty: 0 };
  const ordered = fefoOrder(buckets);
  const covering = coveringBucket(ordered, need);
  if (covering) return { lines: [{ bucket: covering, qty: need }], shortQty: 0 };
  const lines: PlannedSource<B>[] = [];
  let left = need;
  for (const b of ordered) {
    if (left <= 0) break;
    const qty = Math.min(left, b.freeQty);
    lines.push({ bucket: b, qty });
    left -= qty;
  }
  return { lines, shortQty: left };
}

/* ------------------------------------------------------------ disassemble */

export interface LocatedBucket {
  readonly id: string;
  readonly locationId: string;
  readonly lpId: string | null;
  readonly onHand: number;
  readonly freeQty: number;
  readonly lockedBy?: string | null;
}

/**
 * Default kit stock for Disassemble: the bucket at the work order's output location (where its
 * kits were built) with the most free stock, else the first unlocked bucket, else the first.
 */
export function defaultKitBucket<B extends LocatedBucket>(
  buckets: readonly B[],
  preferLocationId: string | null,
): B | null {
  const usable = buckets.filter((b) => !b.lockedBy && b.freeQty > 0);
  const atOutput = preferLocationId ? usable.filter((b) => b.locationId === preferLocationId) : [];
  if (atOutput.length) return atOutput.reduce((best, b) => (b.freeQty > best.freeQty ? b : best));
  return usable[0] ?? buckets[0] ?? null;
}

/** On-hand of a product at one location (and LP when given); 0 when none is there. */
export function componentStockAt(
  buckets: readonly LocatedBucket[],
  locationId: string,
  lpId: string | null,
): number {
  return buckets
    .filter((b) => b.locationId === locationId && (!lpId || b.lpId === lpId))
    .reduce((sum, b) => sum + b.onHand, 0);
}
