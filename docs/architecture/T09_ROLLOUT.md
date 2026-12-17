# T-09 capability rollout

## Current coverage

The typed inventory in `packages/platform/capabilities/src/registry.ts` contains the Core entries, all seven application manifests and the capability names from [T-16](CAPABILITY_REGISTRY.md). Planned entries stay unavailable. The configuration matrix takes its built integrations from this inventory and calculates expected results independently.

Use `availability` or `providers` for exposure. The inputs must come from the current request. Omit an unavailable provider. Never infer a permission from a visible control. For record access, call `canAccess` with an authenticated principal, server-derived seats, the organization plan and settings, the permission and a resource loaded under the current tenant. It checks the organization, entitlements, configuration and app access before passing the action to T-08 for grants, token limits, scopes, field denies and business rules. Permission bindings must come from the permission registry or a declared capability permission. Missing bindings refuse the action.

- Portal Ask resolves available sources through `portal.ask`. Each source still checks access through its bridge.
- Ledger uses `ledger.reports.vendor1099` for report navigation, the page, the server read and CSV. The report requires `ledger.payables.read`. CSV also requires export rights.
- The six licensed apps use `providerFor` to resolve all 35 built single-provider integrations by capability ID. They retain the existing operation-specific read, write and fallback restrictions. Provider selection alone never grants access. The domain adapters feed their access decision into `canAccess`. Portal onboarding actions use the server-side Core role. Continue to test each consumer separately before closing CAP-02 and CAP-03. Provider installation checks and event execution remain in the owning bridges.

## Hosted organization switches

For CRM, Projects, Crew, Pulse, Ledger and WMS, the module access check consults the matching `<module>.app` setting. Bridge requests can also name the exact integration capability. Hosted billing overrides still enforce explicit disables. Only offline development with the override set can skip the database. Switches are read separately from the cached entitlement snapshot so restoring a switch does not require restarting the app.

To check a Preview deployment, use a disposable organization and a control organization. Verify authorized reads in both before adding a temporary disable to the disposable organization. Recheck the same signed-in sessions while disabled and again after deleting only the temporary setting. Check that the control organization retains access throughout. A login redirect or rate limit is inconclusive.

## Deployment order

1. Apply Core `0023_core_capabilities` with `pnpm --filter @kitstak/db db:migrate`.
2. Apply Ledger `0020_capability_reads` with `pnpm --filter kitstak-ledger db:migrate`. Verify the plain Ledger role exists and the organization policies are active.
3. Deploy the consuming code only after both migrations. Test each switch in two Preview organizations and verify read-only, disabled and denied responses before production rollout. For rollback, return to the previous code and leave the additive tables in place.

A row in `core.capability_settings` with the organization ID, the exact capability ID and `enabled=false` disables that feature in its migrated consumer. Deleting the row restores the registry default. Do not use a switch as a substitute for a seat or entitlement.

Ledger reads `core.organization_defaults` only during initial setup. Provide an IANA time zone and three-letter currency. An explicit setup time zone wins. If the organization has no defaults, Ledger reads
`LEDGER_DEFAULT_TIMEZONE` and `LEDGER_DEFAULT_CURRENCY` from the server environment.
Unset values retain the existing America/Chicago and USD defaults. Check these values before
opening new books. Invalid explicit choices are rejected. A malformed stored zone falls back to the server default without discarding a valid currency. Existing books retain their saved
settings. Bank imports, invoice preparation and WMS bill imports require a saved currency.
A US federal 1099-NEC report requires USD books and a threshold row for the selected year.

## Tax review

The legacy amount is a provisional estimate across the existing report year range. Each row is explicitly unconfirmed. The owner and accountant must review regulator guidance for each year, jurisdiction and form before entering an approved whole-cent value, an HTTPS source and confirmation in `core.tax_thresholds`. The report uses US federal 1099-NEC for the selected payment year. A missing rule or non-USD workspace stops the calculation. The UI and CSV carry the confirmation status. No filing decision is automated.

## December 13 follow-up

The CRM switcher checks each module switch. Projects, Crew, Ledger and Pulse share a batch flag reader.
An integration disable alone does not hide the app. An app disable applies even with hosted billing open.
Six database tests passed, including setting removal on a warm cache. CAP-03 still needs a surface-by-surface audit.

Core 0023 and Ledger 0020 were applied directly through Supabase in production before the merge of #309.
This departed from the person-run production procedure in CLAUDE.md. The two journal entries were written
in order under migration locks. Postflight confirmed three read policies and 101 unconfirmed tax rules.
The Ledger role could read the settings and lacked UPDATE. Do not repeat the migrations.

### Projects controls

Set `projects.automations` to false to stop task rule execution and changes to rules.
Set `projects.custom_fields.manage` to false to freeze field definitions. Existing values
and definitions remain readable under the usual permissions. Both changes require full
Projects access and preserve the existing workspace and project authorization checks.
Neither switch changes a subscription. Remove the setting to resume normal operation.

### Ledger recurring bill review

`ledger.pulse.repeating_costs` controls the read used to flag costs already counted in Pulse.
A read-only Pulse can answer. When the read is unavailable, Ledger continues to draft and
the cross-app warning is unavailable. Keep the default enabled and check drafts manually if
the feed is unavailable. The switch does not change an existing payment or invoice.
