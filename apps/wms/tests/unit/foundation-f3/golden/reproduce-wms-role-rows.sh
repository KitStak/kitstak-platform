#!/bin/bash
# Verify from the repository root with full history and installed dependencies.
#   d=apps/wms/tests/unit/foundation-f3/golden
#   bash "$d/reproduce-wms-role-rows.sh" | cmp - "$d/wms-role-rows.json"
# Only stdout and a temporary directory are written. CI reads the frozen JSON directly.
set -euo pipefail
d=$(mktemp -d)
trap 'rm -f "$d"/{cases,legacy,registry,wms-permission-catalog,wms-permission-catalog-data}.ts; rmdir "$d"' EXIT
base=aa258414375efac852ec223989156b0ea9959580
old=8a2f27ae40080ef076e572b6b52c0fa6ec60c0da
# The T-10 baseline includes an early shared reader. Its catalog is identical
# to that of the last independent legacy implementation (19321ce3^).
git diff --quiet "$old" "$base" -- packages/db/src/wms-permission-catalog{,-data}.ts
for name in wms-permission-catalog wms-permission-catalog-data; do
  git show "$base:packages/db/src/$name.ts" > "$d/$name.ts"
done
git show "$old:packages/db/src/wms-access.ts" > "$d/legacy.ts"
git show "$base:packages/permissions/src/apps/wms.ts" > "$d/registry.ts"
cat > "$d/cases.ts" <<'TS'
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_KEYS, PERMISSIONS, SELF_SERVICE_PERMISSIONS, SUPERVISOR_CLERK_PERMISSIONS } from './wms-permission-catalog';
import { wmsEffectivePermissions } from './legacy';
import { NAMES } from './registry';
TS
git show "$base:apps/wms/src/server/db/seed/access.ts" |sed -n '/^const CLIENT_PERMISSION_GROUPS/,/^});/p' >>"$d/cases.ts"
# Shift Supervisor already lists each implied view explicitly.
git show "$base:apps/wms/tests/unit/admin-settings/f110-grant-limit.test.ts" |sed -n '/^const SUPERVISOR_PERMS =/,/^const LACKING =/p' |sed 's/withImpliedViews(\[/[/;s/^\]);/];/' >>"$d/cases.ts"
cat >> "$d/cases.ts" <<'TS'
// Literal role rows from foundation-f3/permissions, admin-settings/f110-grant-limit,
// fulfillment-jobs/assign-eligibility and foundation-f3/f114-assignees at base.
// restrictedAdmin mirrors packages/db/src/role-backfill.db.test.ts.
const snapshots = {};
function add(key,legacyRole,rows,restrictions=[]){
  snapshots[key]={
    permissions:[...wmsEffectivePermissions({legacyRole,hasProfile:true,roleCount:rows.length,granted:rows.flat()})].sort(),
    restrictions:[...new Set(restrictions)].sort(),
  }
}
for(const [key,row] of Object.entries(DEFAULT_ROLE_PERMISSIONS))add(key,key,[row]);
add('client','viewer',[CLIENT_ROLE_PERMISSIONS],['carrier_cost','carrier_account_data','rate_shopping_data']);
const clerk=['inventory.atp.view','bogus.key.x'];
const audit=['reports.change_log.view'];
add('clerk','operator',[clerk],['carrier_cost']);
add('audit','operator',[audit],['carrier_cost','rate_shopping_data']);
add('union','operator',[clerk,audit],['carrier_cost','carrier_cost','rate_shopping_data']);
add('narrowAdmin','admin',[['inventory.atp.view']]);
add('restrictedAdmin','admin',[[]],['carrier_cost','carrier_account_data']);
add('empty','viewer',[[]]);
add('floor','operator',[['inventory.count_plans.view']]);
add('restrictedFloor','operator',[['inventory.count_plans.view']],['carrier_cost']);
add('shiftSupervisor','operator',[SUPERVISOR_PERMS]);
add('strong','operator',[[...SUPERVISOR_PERMS,LACKING]]);
add('restrictedLead','operator',[SUPERVISOR_PERMS],['carrier_cost']);
add('nightSupervisor','operator',[DEFAULT_ROLE_PERMISSIONS.manager.filter(k=>!SUPERVISOR_CLERK_PERMISSIONS.includes(k))]);
add('taskClerk','operator',[['fulfillment.task_details.execute_task']]);
add('countClerk','operator',[['fulfillment.task_details.execute_task','inventory.count_plans.edit','inventory.count_plans.update_inv','mobile.cycle_count.view']]);
console.log(JSON.stringify({names:Object.fromEntries([...PERMISSION_KEYS].sort().map(k=>[k,NAMES[k]])),snapshots},null,2));
TS
apps/wms/node_modules/.bin/tsx "$d/cases.ts" | node_modules/.bin/prettier --parser json
