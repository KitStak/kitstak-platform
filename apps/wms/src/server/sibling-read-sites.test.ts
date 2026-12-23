/**
 * Guard for the sibling rule (CR-4, F-127): only display code may ask for the `read` use, which
 * shows a view only app. A lookup that also feeds a link, a task, a picker or a push must keep the
 * default `write`. A new file that passes `read` to a sibling lookup fails here until it is
 * reviewed as display only and added to the list.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');
const LOOKUPS = /\b(wmsSiblingLevel|siblingAccessForOrg|crmAccess|unavailable|crewOpen|ledgerLevel)\(/;

/** Reviewed as display only (the WMS slice of F-127). */
const DISPLAY_ONLY = [
  'server/crew/crew-people.ts',
  'server/crm/accounts.ts',
  // The client panel only shows the linked accounts; linking stays in `crm/accounts.ts`.
  'server/entity-panel/client-reads.ts',
  // The bill's Ledger line (`ledgerLineReach`); Send to Ledger stays at `write` (`ledgerSendReach`).
  'server/ledger/bridge.ts',
  'server/projects/bridge.ts',
  'server/pulse/bridge.ts',
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('sibling read sites', () => {
  it('passes the read use only from reviewed display code', () => {
    const found = files(SRC)
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return /,\s*['"]read['"]\s*\)/.test(text) && LOOKUPS.test(text);
      })
      .map((path) => relative(SRC, path).split(sep).join('/'))
      .sort();
    expect(found).toEqual([...DISPLAY_ONLY].sort());
  });
});
