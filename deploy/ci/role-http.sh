#!/usr/bin/env bash
# Run from a disposable checkout alongside a pinned baseline. Each app job has
# its own local Postgres service with a freshly seeded kitstak_http_seed.
set -euo pipefail
umask 077
app=${1:?expected application}
case "$app" in
  crm|crew|ledger|portal|projects|pulse|wms) ;;
  *) echo 'Unknown role test application' >&2; exit 2 ;;
esac
[[ ${CI:-} == true && ${DATABASE_URL:-} =~ ^postgres://postgres:[a-zA-Z0-9_-]+@127\.0\.0\.1:(5432|5544)/kitstak_http_seed$ ]] || {
  echo 'Use a disposable CI database on loopback.' >&2
  exit 2
}
: "${T08_BASE_REVISION:?}" "${T08_NEXT_REVISION:?}" "${T08_REPORT_PATH:?}"
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base="$(cd ../baseline && pwd)"
candidate="$PWD"
export ENTITLEMENTS_DEV_ALLOW_ALL=0 NEXT_TELEMETRY_DISABLED=1
export BETTER_AUTH_SECRET=ci-only-auth-secret-not-used-anywhere-real
unset KITSTAK_CORE_ROLE_APPS
# The names are fixed. Never reuse or overwrite a previous run's fixtures.
(
  cd packages/db
  node <<'JS'
const { Client } = require('pg');
const url = new URL(process.env.DATABASE_URL);
url.pathname = '/postgres';
const client = new Client({ connectionString: url.href });
(async () => {
  await client.connect();
  try {
    await client.query('CREATE DATABASE kitstak_http_base TEMPLATE kitstak_http_seed');
    await client.query('CREATE DATABASE kitstak_http_next TEMPLATE kitstak_http_seed');
  } finally {
    await client.end();
  }
})().catch(() => { console.error('Could not create the two fresh role test databases.'); process.exitCode = 1; });
JS
)
scratch=$(mktemp -d)
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill -TERM -- "-$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -f -- "$scratch/base.log" "$scratch/next.log" "$scratch/base.json" "$scratch/next.json"
  rmdir "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
for side in base next; do
  url="${DATABASE_URL%/*}/kitstak_http_$side"
  T08_FIXTURE_PATH="$scratch/$side.json" DATABASE_URL="$url" DIRECT_URL="$url" pnpm --filter @kitstak/db exec tsx scripts/role-http-fixture.ts "$app"
  (
    if [[ "$side" == base ]]; then
      cd "$base/apps/$app"
      port=3741
    else
      cd "$candidate/apps/$app"
      port=3742
      export KITSTAK_CORE_ROLE_APPS=core
      if [[ "$app" != portal ]]; then export KITSTAK_CORE_ROLE_APPS="core,$app"; fi
    fi
    origin="http://127.0.0.1:$port"
    export DATABASE_URL="$url" DIRECT_URL="$url" BETTER_AUTH_URL="$origin" NEXT_PUBLIC_APP_URL="$origin"
    export "NEXT_PUBLIC_${app^^}_URL=$origin"
    exec setsid node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p "$port"
  ) >"$scratch/$side.log" 2>&1 &
  pids+=("$!")
done
# Wait for both children. Never publish Next logs, session headers or demo payloads.
for side in base next; do
  if [[ "$side" == base ]]; then pid=${pids[0]}; else pid=${pids[1]}; fi
  for attempt in {1..120}; do
    if ! kill -0 "$pid" 2>/dev/null; then echo "$side server exited early" >&2; exit 1; fi
    if grep -q 'Ready in' "$scratch/$side.log"; then break; fi
    if [[ "$attempt" == 120 ]]; then echo "$side server did not start" >&2; exit 1; fi
    sleep 1
  done
done
# A refused request must not persist a team. Use a fresh connection after
# the response and check both copies, even if the status comparison fails.
check_guest_write() {
  [[ "$app" == crm ]] || return 0
  (
    cd packages/db
    node <<'JS'
const { Client } = require('pg');
(async () => {
  for (const side of ['base', 'next']) {
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = '/kitstak_http_' + side;
    const client = new Client({ connectionString: url.href });
    await client.connect();
    try {
      const result = await client.query("SELECT 1 FROM core.team WHERE name = $1", ['T08 Guest Regression Team']);
      if (result.rowCount !== 0) throw Error('Unexpected team');
    } finally {
      await client.end();
    }
  }
})().catch(() => { console.error('Could not verify guest write isolation.'); process.exitCode = 1; });
JS
  )
  echo "CRM guest test team absent on both sides ($1)"
}
check_guest_write before
status=0
T08_BASE_FIXTURE="$scratch/base.json" T08_NEXT_FIXTURE="$scratch/next.json" \
  pnpm --filter @kitstak/config-matrix exec tsx scripts/ci-paired.ts "$app" || status=$?
check_guest_write after
exit "$status"
