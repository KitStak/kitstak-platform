import { readFileSync } from 'node:fs';

// Read only checked-in synthetic account defaults. Custom local seeds can override via the CLI.
export function demoPassword(app) {
  const source =
    app === 'wms' || app === 'ledger'
      ? '../../apps/wms/src/server/db/seed/access.ts'
      : '../../apps/crm/src/server/db/seed/index.ts';
  const password = readFileSync(new URL(source, import.meta.url), 'utf8').match(
    /const (?:DEFAULT_SEED|DEMO)_PASSWORD = '([^']+)';/,
  )?.[1];
  if (!password) throw new Error('Cannot identify the seeded demo password.');
  return password;
}
