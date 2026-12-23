/**
 * The standalone fallbacks of Projects in the pull request job (FB-01, FB-02 and FB-06 of
 * `SUBSCRIPTION_LIFECYCLE.md` section 4.2). The whole configuration matrix runs nightly; this is a
 * cut of it, through the same runner (`describeMatrix`) and the same three checks
 * (`src/test/matrix-fallbacks.ts`), with the plan gate on (the runner stubs
 * ENTITLEMENTS_DEV_ALLOW_ALL to 0):
 *
 * - FB-01, the material list typed by hand: Projects in full, the WMS full, view only, locked, absent;
 * - FB-02, hours typed by hand: Projects in full, Crew full, view only, locked, absent;
 * - FB-06, the Projects report: Projects in full and view only, Pulse full, view only, locked, absent.
 *
 * Every check runs in every configuration of the cut. Needs DATABASE_URL: without a database it
 * skips locally and fails in CI.
 */
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import {
  APP_STATES,
  NOT_APPLICABLE,
  RELEASE_SET,
  cutDatabaseConfigured,
  describeMatrix,
  knownFailuresForSurfaces,
} from '@kitstak/config-matrix';
import {
  FALLBACK_CONFIGURATIONS,
  FALLBACK_CUTS,
  fallbackChecks,
  setupFallbacks,
} from '@/test/matrix-fallbacks';

const PARTNER = { 'FB-01': 'wms', 'FB-02': 'crew', 'FB-06': 'pulse' } as const;
const PROJECTS_STATES = { 'FB-01': ['F'], 'FB-02': ['F'], 'FB-06': ['F', 'V'] } as const;

describe('the pull request cut of the standalone fallbacks', () => {
  it('names the three rows, each with a check of the matrix suite', () => {
    expect(FALLBACK_CUTS.map((cut) => cut.row)).toEqual(['FB-01', 'FB-02', 'FB-06']);
    expect(FALLBACK_CUTS.map((cut) => cut.surface)).toEqual(fallbackChecks.map((check) => check.surface));
  });

  it.each(FALLBACK_CUTS)(
    '$row runs against its partner app full, view only, locked and absent',
    ({ row, surface, configurations }) => {
      const check = fallbackChecks.find((candidate) => candidate.surface === surface)!;
      for (const projects of PROJECTS_STATES[row])
        for (const partner of APP_STATES) {
          const found = configurations.filter(
            (configuration) =>
              configuration.states.projects === projects && configuration.states[PARTNER[row]] === partner,
          );
          expect(found, `${row}: Projects ${projects}, ${PARTNER[row]} ${partner}`).not.toHaveLength(0);
        }
      for (const configuration of configurations) {
        // A row of the nightly's release set, run here by the runner, with an answer to compare.
        expect(RELEASE_SET).toContain(configuration);
        expect(FALLBACK_CONFIGURATIONS).toContain(configuration);
        expect(check.expected(configuration.states), configuration.id).not.toBe(NOT_APPLICABLE);
      }
    },
  );
});

if (cutDatabaseConfigured())
  await describeMatrix(vitest, {
    app: 'projects',
    label: 'standalone fallbacks, pull request cut',
    evidence: false,
    warehouse: true,
    checks: fallbackChecks,
    configurations: FALLBACK_CONFIGURATIONS,
    knownFailures: knownFailuresForSurfaces(
      'projects',
      fallbackChecks.map((check) => check.surface),
    ),
    setup: setupFallbacks,
  });
else
  describe.skip('configuration matrix: projects (standalone fallbacks, pull request cut)', () => {
    it('needs DATABASE_URL', () => {});
  });
