/**
 * Reads the list of seeded demo accounts out of the F-144 data fix
 * (deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql), for the tests that keep that list
 * equal to what the demo seeds create (`seeded-accounts.pinned.test.ts` in each app that seeds a
 * login). Tests only: nothing at run time reads the data fix.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface SeededAccount {
  readonly email: string;
  readonly name: string;
  /** The slug of the demo organization the seed puts the account in. */
  readonly orgSlug: string;
  /** The app whose seed creates it: wms, crm, crew or ledger. */
  readonly source: string;
}

export const SEEDED_ACCOUNTS_FIX_PATH = fileURLToPath(
  new URL('../../../deploy/data-fixes/2026-12-23-f144-seeded-accounts-list.sql', import.meta.url),
);

const START = '-- f144:seeded:start';
const END = '-- f144:seeded:end';
const ROW = /^\s*\('([^']+)', '([^']+)', '([^']+)', '([^']+)'\),?$/;

/** PURE. The rows between the two markers. Throws on a line it cannot read, so no row is skipped. */
export function parseSeededAccounts(sqlText: string): SeededAccount[] {
  const start = sqlText.indexOf(START);
  const end = sqlText.indexOf(END);
  if (start === -1 || end === -1 || end < start) throw new Error('The seeded account markers are missing.');
  return sqlText
    .slice(start + START.length, end)
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const match = ROW.exec(line);
      if (!match) throw new Error(`Cannot read this seeded account row: ${line.trim()}`);
      return { email: match[1]!, name: match[2]!, orgSlug: match[3]!, source: match[4]! };
    });
}

/** The seeded accounts the data fix lists, optionally only those one app's seed creates. */
export function seededAccountsInFix(source?: string): SeededAccount[] {
  const rows = parseSeededAccounts(readFileSync(SEEDED_ACCOUNTS_FIX_PATH, 'utf8'));
  return source ? rows.filter((row) => row.source === source) : rows;
}
