# T-09 capability rollout

## Current coverage

The typed inventory in `packages/platform/capabilities/src/registry.ts` contains the Core entries, all seven application manifests and the capability names from [T-16](CAPABILITY_REGISTRY.md). Planned entries stay unavailable. The configuration matrix takes its built integrations from this inventory and calculates expected results independently.

Use `availability` or `providers` for exposure. The inputs must come from the current request. Omit an unavailable provider. Never infer a permission from a visible control. For record access, call `canAccess` with an authenticated principal, server-derived seats, the organization plan and settings, the permission and a resource loaded under the current tenant. It checks the organization, entitlements, configuration and app access before passing the action to T-08 for grants, token limits, scopes, field denies and business rules. Permission bindings must come from the permission registry or a declared capability permission. Missing bindings refuse the action.

- Portal Ask resolves available sources through `portal.ask`. Each source still checks access through its bridge.
- Ledger uses `ledger.reports.vendor1099` for report navigation, the page, the server read and CSV. The report requires `ledger.payables.read`. CSV also requires export rights.
- The six licensed apps use `providerFor` to resolve all 35 built single-provider integrations by capability ID. They retain the existing operation-specific read, write and fallback restrictions. Provider selection alone never grants access. Migrate remaining domain checks and surfaces to settings and `canAccess` with role, scope, removal and standalone tests before closing CAP-02 and CAP-03. Provider installation checks and event execution remain in the owning bridges.

## Deployment order

1. Apply Core `0023_core_capabilities` with `pnpm --filter @kitstak/db db:migrate`.
2. Apply Ledger `0020_capability_reads` with `pnpm --filter kitstak-ledger db:migrate`. Verify the plain Ledger role exists and the organization policies are active.
3. Deploy the consuming code only after both migrations. Test each switch in two Preview organizations and verify read-only, disabled and denied responses before production rollout. For rollback, return to the previous code and leave the additive tables in place.

A row in `core.capability_settings` with the organization ID, the exact capability ID and `enabled=false` disables that feature in its migrated consumer. Deleting the row restores the registry default. Do not use a switch as a substitute for a seat or entitlement.

Ledger reads `core.organization_defaults` only during initial setup. Provide an IANA time zone and three-letter currency. An explicit setup time zone wins. Existing books retain their saved settings.

## Tax review

The legacy amount is a provisional estimate across the existing report year range. Each row is explicitly unconfirmed. The owner and accountant must review regulator guidance for each year, jurisdiction and form before entering an approved whole-cent value, an HTTPS source and confirmation in `core.tax_thresholds`. The report uses US federal 1099-NEC for the selected payment year. A missing rule or non-USD workspace stops the calculation. The UI and CSV carry the confirmation status. No filing decision is automated.
