# T-22 package boundaries

Run `pnpm --filter @kitstak/config lint` from the repository. The packages CI job
runs this uncached because it examines files outside the config package.

Applications use public package exports. Runtime packages cannot import applications.
The checker parses static imports, reexports, literal dynamic imports, require calls and
type imports. Crew E2E setup still uses two Ledger test helpers. The marketing catalog
generator reads Projects source offline. These tooling exceptions do not apply to runtime code.

Domain SQL that names another schema belongs in a shared adapter. The initial scan found
225 references across 78 files, including CRM services and WMS repositories. The per-file and per-table limits in
`packages/config/domain-sql.json` prevent increases. Lint also requires limits to shrink when moving queries.
The check covers literal schema references. It cannot resolve computed query fragments,
runtime aliases or access through arbitrary database clients. Database policies still apply.
