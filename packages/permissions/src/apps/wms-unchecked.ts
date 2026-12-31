/**
 * The WMS permission keys that a screen reads to hide a button and no server code checks (PR-11, AF-75).
 * Clearing one stops no request, so the role editor shows each as "Not enforced yet". The keys nothing
 * read at all were removed (OR-109, F-263, `packages/db/src/wms-retired-permissions.ts`).
 *
 * `test/unenforced.test.ts` holds this list to the code and to the registry: a catalog key that no code
 * names fails. The list can only shrink.
 */
export const UNCHECKED_WMS_KEYS: readonly string[] = [
  'inventory.purchase_orders.create_new_product',
  'settings.products.label',
];

const unchecked: ReadonlySet<string> = new Set(UNCHECKED_WMS_KEYS);

/** True when no WMS server code checks the key yet. */
export function isUncheckedWmsKey(key: string): boolean {
  return unchecked.has(key);
}
