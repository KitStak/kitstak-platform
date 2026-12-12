/**
 * Guard for the sibling rule (CR-4, F-127): only display code may ask for the `read` use, which
 * shows a view only app. A shared lookup that also feeds a link, a sync or a job must keep the
 * default `write`. A new file that passes `read` to a sibling lookup fails here until it is
 * reviewed as display only and added to the list.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..');
const LOOKUPS =
  /\b(integrationAvailability|wmsSchemaFor|crmReady|wmsReady|projectsReady|getDeals|getAccounts|listWorkOrders|listRecentShipments|getProjects|tasksOfProjects|orgSiblingLevel|orgSiblingLevels)\b/;

/** Reviewed as display only (the PR for the Pulse slice of F-127). */
const DISPLAY_ONLY = [
  'features/clients/client-page.tsx',
  'server/domain/entries.ts',
  'server/domain/job-shipments.ts',
  'server/domain/job-tasks.ts',
  'server/domain/jobs.ts',
  'server/domain/sync.ts',
  'server/integrations/records.ts',
];
/** Where the lookups are defined: they take `use` and pass it on. */
const DEFINITIONS = [
  'server/entitlements.ts',
  'server/integrations/crm.ts',
  'server/integrations/detect.ts',
  'server/integrations/projects.ts',
  'server/integrations/wms.ts',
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
        return /['"]read['"]/.test(text) && LOOKUPS.test(text);
      })
      .map((path) => relative(SRC, path).split(sep).join('/'))
      .filter((path) => !DEFINITIONS.includes(path))
      .sort();
    expect(found).toEqual([...DISPLAY_ONLY].sort());
  });
});
