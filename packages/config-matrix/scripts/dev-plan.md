# Plan and role fixtures for local screenshots

Run from the repository root on a disposable seed. This command **replaces all six entitlement rows**
of the selected demo organization. It keeps app data and other organizations intact. It adds role
assignments for the three seeded accounts, without changing their passwords. Use a separate database
for billing tests. Refusals roll back the whole transaction.

```sh
bash deploy/dev/db-setup.sh
source deploy/dev/lib.sh
export DATABASE_URL="$DEV_DATABASE_URL"
pnpm --silent --filter @kitstak/config-matrix exec tsx scripts/dev-plan.ts crm standalone
```

The final command sets the plan and prints the slug and three synthetic sign-in emails as JSON.
Pass the same database to the app server. Start it with `ENTITLEMENTS_DEV_ALLOW_ALL=0` and
`KITSTAK_CORE_ROLE_APPS=core,crm,wms,projects,pulse,crew,ledger`. A running server must pick up these
flags before capture. Use a fresh browser context for each role.

## Plans

Choose an app from the table and one of the following plans.

- `standalone` gives access only to the selected product. Portal standalone is Core with no paid products.
- `integrated` enables all six.
- Any named configuration from the [matrix](../../../docs/architecture/CONFIGURATION_MATRIX.md) works,
  including `C-00` through `C-63`, the pairwise cases, `V-crm` and `L-ledger`.
- Six letters give independent states in CRM, WMS, Projects, Pulse, Crew, Ledger order.
  For example, `FVAATL` means active CRM, view-only WMS, absent Projects and Pulse, Crew on trial and locked Ledger.

| Code | Entitlement                  | Access    |
| ---- | ---------------------------- | --------- |
| F    | Active manual grant          | Full      |
| V    | Paid period ended            | View only |
| L    | Staff revoke                 | Locked    |
| A    | No row                       | Locked    |
| T    | Trial                        | Full      |
| E    | Expired trial                | View only |
| D    | Past due within grace        | Full      |
| P    | Past due beyond grace        | View only |
| U    | Unpaid without a period date | View only |
| C    | Canceled with paid time left | Full      |

## Stock role table

Each invocation adds Core and the chosen application's assignments. Portal also includes CRM for
the launcher. The custom role is named **Screenshot reader**. Its grants are restricted to the
viewer's `.read` and `.view` permissions. All three identities have the app's required demo scopes.
To exercise several apps as the same person, run the command for each app sharing the organization,
using the same plan for each. Accounts use the CRM or WMS local seed credentials for their organization.

| App      | Organization       | Owner             | Viewer  | Custom  |
| -------- | ------------------ | ----------------- | ------- | ------- |
| Portal   | northwind-robotics | maya              | aisha   | sofia   |
| CRM      | northwind-robotics | maya              | aisha   | sofia   |
| Projects | northwind-robotics | maya              | aisha   | sofia   |
| Pulse    | northwind-robotics | maya              | aisha   | sofia   |
| Crew     | northwind-robotics | maya              | aisha   | sofia   |
| WMS      | kitstak            | admin (WMS Admin) | cs.team | finance |
| Ledger   | kitstak            | admin             | cs.team | finance |

Only literal loopback PostgreSQL URLs for the marked local `kitstak` database or disposable
`kitstak_screens` database are accepted. The latter also gets the role activation markers required
by production builds in CI. The CLI itself refuses production mode and Vercel. It checks seed
identities and refuses linked Stripe records or conflicting role assignments. Restore a normal
fully enabled demo with `integrated`. Discard the disposable database to remove the test roles.
