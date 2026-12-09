/**
 * Damage reason a return station Quarantine receive carries (F-04). KitStak models holds as damage
 * reasons: the unit counts as damaged, so every allocator skips it until the reason is cleared.
 * Shared by the server (returns receive) and the inventory screens, which show the hold by name.
 */
export const QUARANTINE_DAMAGE_REASON = 'Quarantined';

/** Status a bucket shows: a quarantined Stock bucket reads "Quarantined", not "Stock" (F-04). */
export function displayInventoryStatus(status: string, damageReason: string | null | undefined): string {
  return status === 'Stock' && damageReason === QUARANTINE_DAMAGE_REASON ? QUARANTINE_DAMAGE_REASON : status;
}
