#!/usr/bin/env bash
# Prepare a migrated test database for test/server.test.ts: the two organizations of fixture.sql,
# then the read only role. Never point it at a real database.
#   test/db-setup.sh <admin url> <password for kitstak_mcp_ro>
set -euo pipefail
: "${1:?admin url of a migrated, disposable database}" "${2:?password for kitstak_mcp_ro}"
cd "$(dirname "${BASH_SOURCE[0]}")"
psql "$1" -q -v ON_ERROR_STOP=1 -f fixture.sql
psql "$1" -q -v role_password="$2" -v tenant_schema=wms_11111111222243338444555555555555 \
  -f ../sql/readonly-role.sql
