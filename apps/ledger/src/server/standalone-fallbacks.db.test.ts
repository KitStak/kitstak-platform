/**
 * The standalone fallback of Ledger in the pull request job (FB-06 of `SUBSCRIPTION_LIFECYCLE.md`
 * section 4.2): Ledger serves its own report whatever the state of Pulse. The whole configuration
 * matrix runs nightly; this is a cut of it, through the same runner (`describeMatrix`) and the same
 * check (`src/test/matrix-fallbacks.ts`), with the plan gate on (the runner stubs
 * ENTITLEMENTS_DEV_ALLOW_ALL to 0): Ledger in full and view only, Pulse full, view only, locked and
 * absent.
 *
 * Needs DATABASE_URL: without a database it skips locally and fails in CI.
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
import { FALLBACK_CONFIGURATIONS, fallbackChecks, setupFallbacks } from '@/test/matrix-fallbacks';

describe('the pull request cut of the standalone fallback', () => {
  it('runs FB-06 against Pulse full, view only, locked and absent', () => {
    expect(fallbackChecks.map((check) => check.surface)).toEqual(['fallback:FB-06 own report']);
    for (const ledger of ['F', 'V'] as const)
      for (const pulse of APP_STATES) {
        const found = FALLBACK_CONFIGURATIONS.filter(
          (configuration) => configuration.states.ledger === ledger && configuration.states.pulse === pulse,
        );
        expect(found, `Ledger ${ledger}, Pulse ${pulse}`).not.toHaveLength(0);
      }
    for (const configuration of FALLBACK_CONFIGURATIONS) {
      // A row of the nightly's release set, run here by the runner, with an answer to compare.
      expect(RELEASE_SET).toContain(configuration);
      expect(fallbackChecks[0]!.expected(configuration.states), configuration.id).not.toBe(NOT_APPLICABLE);
    }
  });
});

if (cutDatabaseConfigured())
  await describeMatrix(vitest, {
    app: 'ledger',
    label: 'standalone fallback, pull request cut',
    evidence: false,
    warehouse: true,
    setup: setupFallbacks,
    checks: fallbackChecks,
    configurations: FALLBACK_CONFIGURATIONS,
    knownFailures: knownFailuresForSurfaces(
      'ledger',
      fallbackChecks.map((check) => check.surface),
    ),
  });
else
  describe.skip('configuration matrix: ledger (standalone fallback, pull request cut)', () => {
    it('needs DATABASE_URL', () => {});
  });
