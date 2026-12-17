import type { Module } from '@kitstak/entitlements';
import { availability, providers, CAPABILITIES, MANIFESTS, type Tenant } from './index';

/**
 * Shared shell exposure for the product switchers and Portal. Apply the current
 * request's switches after the plan cache.
 * A visible destination is never proof of membership or permission to use it.
 */
export function navigation(
  orgId: string,
  access: Readonly<Partial<Record<Module, 'full' | 'read_only' | 'locked'>>>,
  disabled: ReadonlySet<string>,
) {
  const apps = Object.keys(access) as Module[];
  const tenant: Tenant = {
    orgId,
    entitlements: Object.fromEntries(
      apps.map((app) => [app, access[app] === 'read_only' ? 'view_only' : access[app]]),
    ),
    settings: Object.fromEntries(Array.from(disabled, (id) => [id, false])),
  };
  return {
    app: (app: Module) => availability(tenant, apps, `${app}.app`) !== 'off',
    // A local action must be available in this app alone. Integration controls
    // need their own provider, actor and opt-in decisions.
    nativeFeatures: (app: Module) =>
      MANIFESTS[app].provides.filter((id) => {
        const { requires } = CAPABILITIES[id];
        return (
          requires.length === 1 &&
          requires[0] === app &&
          id !== `${app}.app` &&
          availability(tenant, apps, id) !== 'off'
        );
      }),
    launcher: availability(tenant, apps, 'portal.launcher') !== 'off',
    setup: availability(tenant, apps, 'portal.setup_guide') !== 'off',
    search: availability(tenant, apps, 'portal.search') !== 'off',
    ask: providers(tenant, apps, 'portal.ask'),
  };
}
