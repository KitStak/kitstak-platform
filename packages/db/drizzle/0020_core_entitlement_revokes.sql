/*
 * 0020_core_entitlement_revokes: a staff revoke sticks (F-124, SL-9, TR-16).
 *
 * core.entitlements.revoked_at: when KitStak staff revoked the app (`revokeModule` in
 * @kitstak/entitlements). While it is set, trials and the billing sync never change the row, so a
 * Stripe sync for a subscription that still bills the app does not open it again. Only a manual
 * write clears it: a grant, or a release that hands the app back to billing.
 *
 * Rows that are already canceled by hand are left as they are (revoked_at null): they keep the old
 * behavior, where the next trial or billing write may replace them. Revoke one again to hold it.
 *
 * Safe to run again: ADD COLUMN IF NOT EXISTS.
 */
ALTER TABLE "core"."entitlements" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz;
