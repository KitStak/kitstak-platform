/**
 * Guard for the sibling rule (CR-4, F-127): only display code may ask for the `read` use, which
 * shows a view only app. A shared lookup that also feeds a link, a sync or a job must keep the
 * default `write`. Every `read` in a file that calls a sibling lookup is listed here by the
 * function it sits in, so a new one fails until it is reviewed as display only and added, even in
 * a file such as `jobs.ts` or `sync.ts` that also writes.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..');
const LOOKUPS =
  /\b(integrationAvailability|wmsSchemaFor|crmReady|wmsReady|projectsReady|programsReady|programDirectory|ledgerReady|getDeals|getAccounts|listWorkOrders|listRecentShipments|getProjects|tasksOfProjects|orgSiblingLevel|orgSiblingLevels)\b/;

/**
 * Reviewed as display only (the PR for the Pulse slice of F-127, its follow ups, and the OR-100
 * follow up for the Programs tracker and the Ledger card): each entry is one `read`, named
 * `file#function`. A function with two entries passes `read` twice. The program sync, "Track in
 * Pulse", the program picker, Ledger's feed sync, its invoice links and the switch for Pulse's own
 * repeating costs (`ledgerMakesRepeats`) keep `write` and are not here.
 */
const DISPLAY_ONLY = [
  'features/clients/client-page.tsx#ClientPage',
  // The "Open the CRM account" link on that page: only its address is read, and nothing is saved.
  'features/clients/server/sibling-links.ts#clientSiblingLinks',
  'server/domain/entries.ts#warehouseBase',
  'server/domain/job-program.ts#getJobProgram',
  'server/domain/job-shipments.ts#getJobShipments',
  'server/domain/job-shipments.ts#getJobShipments',
  // A recompute's program plans: they only select from Projects and feed Pulse's own job stats,
  // so the risk badge agrees with the Programs page while Projects is view only.
  'server/domain/job-stats.ts#programPlansFor',
  'server/domain/job-tasks.ts#getJobTaskCosts',
  'server/domain/jobs.ts#hidesProgramJobs',
  'server/domain/jobs.ts#linkModules',
  'server/domain/jobs.ts#listProgramJobLinks',
  'server/domain/profit.ts#getBadges',
  'server/domain/profit.ts#getSummary',
  // The Programs page and menu: shown, read only (`readOnly`, no Track in Pulse), and its reason.
  'server/domain/programs.ts#availabilityOf',
  'server/domain/programs.ts#availabilityOf',
  'server/domain/programs.ts#countTrackedPrograms',
  'server/domain/programs.ts#listTrackedPrograms',
  'server/domain/programs.ts#programForJob',
  'server/domain/programs.ts#programForJob',
  'server/domain/programs.ts#resolveProgram',
  'server/domain/programs.ts#resolveProgram',
  'server/domain/search.ts#searchAll',
  // The Ledger card on Connected apps: View only, with no Sync now.
  'server/domain/sync-ledger.ts#getLedgerConnection',
  'server/domain/sync.ts#getConnectedApps',
  // The client panel only shows what an app has, read only when the app is view only (UX-09).
  'server/entity-panel/viewer.ts#siblingAccess',
  ...Array<string>(7).fill('server/integrations/records.ts#resolveRecords'),
];
/** Where the lookups are defined: they take `use` and pass it on. */
const DEFINITIONS = [
  'server/entitlements.ts',
  'server/integrations/crm.ts',
  'server/integrations/detect.ts',
  'server/integrations/projects.ts',
  'server/integrations/wms.ts',
];

/** The name of the function a node sits in: a declaration, a method, or the variable it is assigned to. */
function enclosingName(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) || ts.isFunctionExpression(at) || ts.isMethodDeclaration(at)) &&
      at.name
    )
      return at.name.getText();
    if (
      ts.isVariableDeclaration(at) &&
      ts.isIdentifier(at.name) &&
      at.initializer &&
      ts.isFunctionLike(at.initializer)
    )
      return at.name.text;
  }
  return '(top level)';
}

/** Every `read` string in a file, named by the function it sits in. */
function readSites(path: string, name: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === 'read')
      out.push(`${name}#${enclosingName(node)}`);
    node.forEachChild(visit);
  };
  visit(source);
  return out;
}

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
        return /['"`]read['"`]/.test(text) && LOOKUPS.test(text);
      })
      .map((path) => ({ path, name: relative(SRC, path).split(sep).join('/') }))
      .filter(({ name }) => !DEFINITIONS.includes(name))
      .flatMap(({ path, name }) => readSites(path, name))
      .sort();
    expect(found).toEqual([...DISPLAY_ONLY].sort());
  });
});
