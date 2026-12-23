/**
 * The reviewed surface list of the nightly reader comparison (`SURFACES_BY_APP`) against the
 * surfaces each app's matrix suite names in its source (fix list F-141). The comparison itself runs
 * only in the nightly, after both matrix runs, so without this a pull request that adds a surface
 * to a suite stays green and the next nightly fails.
 *
 * It reads source, not results: a surface written as a quoted string must be in the list, and every
 * listed surface must be written in the suite, as a quoted string or through one of the suite's
 * `cap:${id}` templates.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { MatrixApp } from './configurations';
import { SURFACES_BY_APP } from './reader-comparison';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Where each app keeps its matrix suite. Projects and Ledger keep their standalone fallback checks
 * in a second file, which the suite spreads into its checks and their pull request cut reads too.
 */
const SUITES: Record<MatrixApp, string | readonly string[]> = {
  crew: 'apps/crew/src/server/config-matrix.matrix.test.ts',
  crm: 'apps/crm/src/server/config-matrix.matrix.test.ts',
  ledger: ['apps/ledger/src/server/config-matrix.matrix.test.ts', 'apps/ledger/src/test/matrix-fallbacks.ts'],
  portal: 'apps/portal/src/server/config-matrix.matrix.test.ts',
  projects: [
    'apps/projects/src/server/config-matrix.matrix.test.ts',
    'apps/projects/src/test/matrix-fallbacks.ts',
  ],
  pulse: 'apps/pulse/src/server/config-matrix.matrix.test.ts',
  wms: 'apps/wms/tests/matrix/config-matrix.matrix.test.ts',
};

/** The surfaces a suite's source names: quoted strings as they are, templates as patterns. */
export function surfacesInSource(source: string) {
  const literals = [...source.matchAll(/\bsurface:\s*'([^']+)'/g)].map((match) => match[1]!);
  const templates = [...source.matchAll(/`(cap:\$\{\w+\}(?:#write)?)`/g)].map(
    (match) => new RegExp('^' + match[1]!.replace(/\$\{\w+\}/, '[a-z0-9_.]+') + '$'),
  );
  return { literals, templates };
}

/** What differs between a suite's source and the reviewed list. Empty when they agree. */
export function surfaceGaps(source: string, listed: readonly string[]) {
  const { literals, templates } = surfacesInSource(source);
  return {
    notListed: literals.filter((surface) => !listed.includes(surface)),
    notInSuite: listed.filter(
      (surface) => !literals.includes(surface) && !templates.some((template) => template.test(surface)),
    ),
  };
}

it('lists every surface each matrix suite names, and nothing a suite does not report', () => {
  expect(Object.keys(SUITES).sort()).toEqual(Object.keys(SURFACES_BY_APP).sort());
  for (const [app, suite] of Object.entries(SUITES) as [MatrixApp, string | readonly string[]][]) {
    const files = typeof suite === 'string' ? [suite] : suite;
    const source = files.map((file) => readFileSync(root + file, 'utf8')).join('\n');
    // A fallback file counts only while the suite spreads its checks in.
    if (files.length > 1) expect(source, app).toContain('...fallbackChecks');
    const gaps = surfaceGaps(source, SURFACES_BY_APP[app]);
    expect(
      gaps,
      app + ': keep SURFACES_BY_APP in reader-comparison.ts in step with ' + files.join(' and '),
    ).toEqual({
      notListed: [],
      notInSuite: [],
    });
  }
});

it('catches a surface added to a suite and a listed surface a suite dropped', () => {
  const suite = "{ surface: 'gate' }, { surface: `cap:${id}` }, { surface: `cap:${id}#write` }";
  expect(surfaceGaps(suite, ['gate', 'cap:a.b', 'cap:a.b#write'])).toEqual({ notListed: [], notInSuite: [] });
  expect(surfaceGaps(suite + ", { surface: 'fallback:new' }", ['gate']).notListed).toEqual(['fallback:new']);
  expect(surfaceGaps("{ surface: 'gate' }", ['gate', 'page', 'cap:a.b']).notInSuite).toEqual([
    'page',
    'cap:a.b',
  ]);
  // A read template does not cover a write surface.
  expect(surfaceGaps('{ surface: `cap:${id}` }', ['cap:a.b#write']).notInSuite).toEqual(['cap:a.b#write']);
});
