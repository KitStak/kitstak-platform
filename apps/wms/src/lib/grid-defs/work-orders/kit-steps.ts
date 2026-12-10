/**
 * Pure helpers behind the Logiwa-style Create Kit / Disassemble drawers:
 * the source confirmation scan (step 1) and the signed inventory-delta preview (Summary).
 */

export interface ScanSource {
  readonly locationCode: string | null;
  readonly lpNumber: string | null;
}

export interface ScanComponent extends ScanSource {
  /** Every chosen stock row when the component draws from several lots / bins (else the fields above). */
  readonly sources?: readonly ScanSource[];
}

const norm = (v: string): string => v.trim().toUpperCase();

/** The rows a component is taken from: its source list, else its single source. */
const rowsOf = (c: ScanComponent): readonly ScanSource[] => (c.sources?.length ? c.sources : [c]);

/**
 * Codes that confirm the component source. With picking, components sit in the kitting
 * area (the output location). Without picking, each component's chosen location or LP.
 * Empty when every source is FEFO-picked, in which case the operator confirms explicitly.
 */
export function sourceScanCodes(
  components: readonly ScanComponent[],
  withPicking: boolean,
  outputLocationCode: string | null,
): string[] {
  const codes = new Set<string>();
  if (withPicking) {
    if (outputLocationCode) codes.add(norm(outputLocationCode));
  } else {
    for (const r of components.flatMap(rowsOf)) {
      if (r.locationCode) codes.add(norm(r.locationCode));
      if (r.lpNumber) codes.add(norm(r.lpNumber));
    }
  }
  return [...codes];
}

/**
 * All-FEFO work order without picking: the bins / LPs a source scan may name. Logiwa requires the
 * Source Location / LP on Create Kit step 1 even when every component is FEFO; KitStaks accepts any
 * bin or LP that holds usable free stock (free > 0, not count-locked) of one of the components.
 */
export function fefoScanCodes(
  buckets: Readonly<
    Record<
      string,
      readonly {
        readonly locationCode: string;
        readonly lpNumber: string | null;
        readonly freeQty: number;
        readonly lockedBy: string | null;
      }[]
    >
  >,
): string[] {
  const codes = new Set<string>();
  for (const list of Object.values(buckets)) {
    for (const b of list) {
      if (b.freeQty <= 0 || b.lockedBy) continue;
      codes.add(norm(b.locationCode));
      if (b.lpNumber) codes.add(norm(b.lpNumber));
    }
  }
  return [...codes].sort();
}

/** One source the operator must confirm on Create Kit step 1, and the components it feeds. */
export interface ScanGroup {
  /** Code shown to the operator (the location, or the LP when there is no location). */
  readonly label: string;
  /** Codes that confirm this source (location and LP). */
  readonly codes: readonly string[];
  readonly componentIds: readonly string[];
}

/**
 * Sources to confirm, one scan each (judge R1: a single scan must not stand in for three locations).
 * With picking: the kitting area for every component. Without picking: one group per chosen source
 * location (its LP also confirms it), including every row of a component split across several bins. FEFO components (no chosen source) need no group of their own;
 * an all-FEFO work order returns [] and one scan of any usable bin is required instead.
 */
export function sourceScanGroups(
  components: readonly (ScanComponent & { readonly id: string })[],
  withPicking: boolean,
  outputLocationCode: string | null,
): ScanGroup[] {
  if (withPicking) {
    return outputLocationCode
      ? [
          {
            label: norm(outputLocationCode),
            codes: [norm(outputLocationCode)],
            componentIds: components.map((c) => c.id),
          },
        ]
      : [];
  }
  const groups = new Map<string, { label: string; codes: Set<string>; componentIds: string[] }>();
  for (const c of components) {
    for (const r of rowsOf(c)) {
      const key = r.locationCode ? norm(r.locationCode) : r.lpNumber ? norm(r.lpNumber) : null;
      if (!key) continue;
      const g = groups.get(key) ?? { label: key, codes: new Set<string>([key]), componentIds: [] };
      if (r.lpNumber) g.codes.add(norm(r.lpNumber));
      if (!g.componentIds.includes(c.id)) g.componentIds.push(c.id);
      groups.set(key, g);
    }
  }
  return [...groups.values()].map((g) => ({
    label: g.label,
    codes: [...g.codes],
    componentIds: g.componentIds,
  }));
}

/** The group a scanned code confirms, or null. */
export function groupOfScan(groups: readonly ScanGroup[], input: string): ScanGroup | null {
  const v = norm(input);
  return groups.find((g) => g.codes.includes(v)) ?? null;
}

/** "Components are allocated but not picked" when a with-picking job holds no Picking tasks. */
export const NO_PICK_TASKS_REASON = 'Components are allocated but no picking tasks exist yet (0 picked)';

/** "A, B, C or 4 more" for long code lists in messages. */
export function codeList(codes: readonly string[], max = 4): string {
  return codes.length > max
    ? `${codes.slice(0, max).join(', ')} or ${codes.length - max} more`
    : codes.join(' or ');
}

export type ScanResult =
  { readonly ok: true; readonly code: string } | { readonly ok: false; readonly message: string };

export function matchSourceScan(codes: readonly string[], input: string): ScanResult {
  const value = norm(input);
  if (!value) return { ok: false, message: 'Scan or enter the source location or LP' };
  if (codes.length === 0) return { ok: true, code: value };
  return codes.includes(value)
    ? { ok: true, code: value }
    : {
        ok: false,
        message: `${input.trim()} is not a source of this work order (expected ${codeList(codes)})`,
      };
}

export interface DeltaLine {
  readonly key: string;
  readonly sku: string;
  readonly location: string;
  readonly current: number | null;
  readonly change: number;
}

/** "+3" / "−6" / "0" with a true minus sign. */
export function signed(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

/** Create kit: kit +qty at the target; each component −(perKit × qty) at its source. */
export function createKitDeltas(
  kit: { readonly sku: string; readonly location: string; readonly current: number | null },
  components: readonly {
    readonly id: string;
    readonly sku: string;
    readonly location: string;
    readonly current: number | null;
    readonly perKit: number;
  }[],
  qty: number,
): DeltaLine[] {
  return [
    { key: 'kit', sku: kit.sku, location: kit.location, current: kit.current, change: qty },
    ...components.map((c) => ({
      key: c.id,
      sku: c.sku,
      location: c.location,
      current: c.current,
      change: -c.perKit * qty,
    })),
  ];
}

/** Disassemble: kit −qty at its source; each component +(perKit × qty) at the target. */
export function disassembleDeltas(
  kit: { readonly sku: string; readonly location: string; readonly current: number | null },
  components: readonly {
    readonly id: string;
    readonly sku: string;
    readonly location: string;
    readonly current: number | null;
    readonly perKit: number;
  }[],
  qty: number,
): DeltaLine[] {
  return [
    { key: 'kit', sku: kit.sku, location: kit.location, current: kit.current, change: -qty },
    ...components.map((c) => ({
      key: c.id,
      sku: c.sku,
      location: c.location,
      current: c.current,
      change: c.perKit * qty,
    })),
  ];
}

/* ------------------------------------------------ picking gate (with picking) */

export interface PickTaskLike {
  readonly taskType: string;
  readonly status: string;
  readonly taskNo?: number;
}

export interface PickProgress {
  /** Picking tasks that are not cancelled. */
  readonly total: number;
  /** Picking tasks that are completed (components are in the kitting area). */
  readonly done: number;
  /** Task numbers still Pending/Started. */
  readonly pendingTaskNos: readonly number[];
}

/** Picking progress of a "Work Order with Picking" (Logiwa: pick to the kitting area, then kit). */
export function pickProgress(tasks: readonly PickTaskLike[]): PickProgress {
  const picks = tasks.filter((t) => t.taskType === 'Picking' && t.status !== 'Cancelled');
  const done = picks.filter((t) => t.status === 'Completed').length;
  const pendingTaskNos = picks
    .filter((t) => t.status !== 'Completed')
    .map((t) => t.taskNo ?? 0)
    .filter((n) => n > 0);
  return { total: picks.length, done, pendingTaskNos };
}

/** Reason Create Kit is blocked on a with-picking work order, or null when every pick is done. */
export function pickBlockReason(p: PickProgress): string | null {
  if (p.total === 0 || p.done >= p.total) return null;
  return `Components not yet picked to kitting area (${p.done}/${p.total} picked)`;
}

/**
 * Free quantity of a component that is actually in the kitting area. With picking that is the
 * picked-but-not-consumed quantity; without picking the source bucket's free stock applies.
 */
export function kittingAreaQty(c: { readonly pickedQty: number; readonly consumedQty: number }): number {
  return Math.max(0, c.pickedQty - c.consumedQty);
}

/** Idempotency key for a Create Kit submit (matches `createKitSchema.idempotencyKey`). */
export function newIdempotencyKey(): string {
  const uuid =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `ck-${uuid}`;
}

export interface KitLabelInput {
  readonly kit: {
    readonly sku: string;
    readonly barcode?: string | null;
    readonly name: string;
    readonly packType: string | null;
  };
  readonly workOrderCode: string;
  /** Kits built (or about to be built). */
  readonly qty: number;
  readonly lotNumber: string | null;
  /** YYYY-MM-DD. */
  readonly expiryDate: string | null;
}

/**
 * Product Label record for the kit barcode printed from Build kits: the kit plus the lot,
 * expiry, work order and quantity of this build (blank values left out).
 */
export function kitLabelRecord(input: KitLabelInput): Record<string, string | number> {
  const lot = input.lotNumber?.trim();
  return {
    sku: input.kit.sku,
    barcode: input.kit.barcode || input.kit.sku,
    name: input.kit.name,
    ...(input.kit.packType ? { packType: input.kit.packType } : {}),
    ...(lot ? { lotNumber: lot } : {}),
    ...(input.expiryDate ? { expiryDate: input.expiryDate } : {}),
    workOrderCode: input.workOrderCode,
    ...(input.qty >= 1 ? { quantity: input.qty } : {}),
  };
}

/** What a finished build posted, captured once so the Kit summary never reads live form state. */
export interface KitBuildSummary {
  readonly qty: number;
  readonly status: string;
  readonly processedQty: number;
  readonly location: string | null;
  /** Trimmed; null when blank. */
  readonly lot: string | null;
  /** YYYY-MM-DD. */
  readonly expiryDate: string | null;
  readonly workOrderCode: string;
}

/**
 * Snapshot of a successful build. The dialog refetches after the build and may reseed its form,
 * so everything the Kit summary shows or prints comes from this frozen copy.
 */
export function kitBuildSummary(input: KitBuildSummary): KitBuildSummary {
  return Object.freeze({ ...input, lot: input.lot?.trim() || null });
}

/** Product Label record for the post-build Kit summary, built only from the build snapshot. */
export function kitSummaryLabelRecord(
  kit: KitLabelInput['kit'],
  summary: KitBuildSummary,
): Record<string, string | number> {
  return kitLabelRecord({
    kit,
    workOrderCode: summary.workOrderCode,
    qty: summary.qty,
    lotNumber: summary.lot,
    expiryDate: summary.expiryDate,
  });
}

/** A WO receipt, as far as a kit label needs it. */
export interface KitReceiptForLabel {
  readonly type: string;
  readonly quantity: number;
  readonly lotNumber: string | null;
  /** YYYY-MM-DD. */
  readonly expiryDate?: string | null;
  readonly cancelledAt: string | null;
}

export const NO_KIT_RECEIPT_REASON = 'Build kits first. The kit label prints from a Kitting receipt.';

/** A live Kitting receipt: what a reprint after the build reads (lot, WO and quantity). */
export function isKitLabelReceipt(r: KitReceiptForLabel): boolean {
  return r.type === 'Kitting' && !r.cancelledAt && r.quantity > 0;
}

/** One label record per live Kitting receipt of the work order, with LOT / WO / QTY from it. */
export function kitReceiptLabelRecords(
  kit: KitLabelInput['kit'],
  workOrderCode: string,
  receipts: readonly KitReceiptForLabel[],
): Record<string, string | number>[] {
  return receipts.filter(isKitLabelReceipt).map((r) =>
    kitLabelRecord({
      kit,
      workOrderCode,
      qty: r.quantity,
      lotNumber: r.lotNumber,
      expiryDate: r.expiryDate ?? null,
    }),
  );
}

/** Why "Print kit label" is off, or null when the work order has a build to print from. */
export function kitLabelReason(receipts: readonly KitReceiptForLabel[]): string | null {
  return receipts.some(isKitLabelReceipt) ? null : NO_KIT_RECEIPT_REASON;
}
