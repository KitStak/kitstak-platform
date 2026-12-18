/**
 * Guard for the sibling rule (CR-4, F-127): only display code may ask for the `read` use, which
 * shows a view only app. A shared lookup that also feeds a sync, a link check, the kiosk job list or
 * a saved plan snapshot must keep the default `write`. A new file that passes `read` to a sibling
 * lookup fails here until it is reviewed as display only and added to the list.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');
const LOOKUPS =
  /\b(siblingStates|ledgerState|isAppConnected|readPulseSetup|readPulsePaces|readLoadedRate|readWmsSetup|orgSiblingLevels|pulseUse)\b/;

/** Reviewed as display only (the PR for the Crew slice of F-127). */
const DISPLAY_ONLY = [
  // Integration visibility and the Connect checklist signal.
  'app/api/v1/me/route.ts',
  'server/integrations/setup.ts',
  // The loaded rate shown beside the plan, never saved.
  'server/domain/plan-core.ts',
  // The plan page, the schedule's plan gaps, Home's plan days and plan against actual (not the snapshot).
  'server/domain/plan.ts',
  // Connected apps: each app's state and the current links, read only for a view only app.
  'server/integrations/connected-apps.ts',
];
/** Where the lookups are defined: they take `use` and pass it on. */
const DEFINITIONS = [
  'server/entitlements.ts',
  'server/integrations/readers.ts',
  'server/integrations/sibling.ts',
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

  it('keeps the saved plan snapshot and the kiosk job list on the write use', () => {
    const core = readFileSync(join(SRC, 'server/domain/plan-core.ts'), 'utf8');
    const snapshot = core.slice(core.indexOf('export async function takePlanSnapshot'));
    expect(snapshot).toContain('planDays(tx, orgId, site, [workDate], { canSeePay: false, writes })');
    expect(snapshot).not.toMatch(/pulseUse/);
    const kiosk = readFileSync(join(SRC, 'server/domain/kiosk-public.ts'), 'utf8');
    expect(kiosk).toContain('readFloorJobs(device.orgId, link[0]?.pulseSiteId ?? null)');
  });
});
