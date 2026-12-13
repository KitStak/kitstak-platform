/**
 * Dev allow-all switch (BLUEPRINT.md §3.2 `src/dev.ts`).
 *
 * `ENTITLEMENTS_DEV_ALLOW_ALL=1` (or `true`) short-circuits `hasModule` to entitled,
 * so every app builds and runs without any billing configured — the buildability
 * guarantee while Stripe integration is deferred.
 *
 * This is the only allow-all rule. Every app's gate (`entitlementsAllowAll` in each app) asks
 * this function and nothing else: `1` or `true` opens every module; unset, empty or any other
 * value enforces the gate, in every environment and whatever `NODE_ENV` says. A script or cron
 * run outside Next is therefore gated unless it sets the flag itself.
 *
 * Where it is set:
 *  - local dev: `deploy/dev/env-init.sh` and each `.env.example` write `1` into `.env.local`.
 *  - unit tests: each app's vitest config sets `1`; gate tests stub it to `0`.
 *  - production and previews: `deploy/push-env.mjs` keeps `1` until billing is enforced
 *    (docs/billing/GO-LIVE.md step 11), then removes it. Orgs are then gated by rows in
 *    `core.entitlements` (a trial, a plan or `pnpm --filter @kitstak/entitlements grant`).
 *
 * The switch is read per call (not cached at import) so tests and scripts can toggle it.
 */

const TRUTHY = new Set(['1', 'true']);

/** True when the environment opts into allow-all entitlements. */
export function isDevAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.ENTITLEMENTS_DEV_ALLOW_ALL?.trim().toLowerCase() ?? '';
  return TRUTHY.has(value);
}

/**
 * Whether entitlement checks let everything through, by the rule every app gates with: only when
 * `ENTITLEMENTS_DEV_ALLOW_ALL` is `1` or `true` (`isDevAllowAll`). Unset, blank or any other value
 * enforces the gate in every environment, whatever `NODE_ENV` says (F-108). One copy, so an app and
 * the bridges that answer for it never disagree.
 */
export function entitlementsAllowAll(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDevAllowAll(env);
}

/** Local builds can run without a database. Hosted billing overrides never override organization switches. */
export function offlineEntitlements(env: NodeJS.ProcessEnv = process.env): boolean {
  return isDevAllowAll(env) && !env.VERCEL_ENV && env.NODE_ENV !== 'production';
}
