/**
 * The standalone fallback of Ledger as a matrix check (`SUBSCRIPTION_LIFECYCLE.md` section 4.2):
 * Ledger's own report without Pulse (FB-06). Two suites read it through the same runner:
 *
 * - `server/config-matrix.matrix.test.ts`, the whole release set, nightly (`pnpm test:matrix`);
 * - `server/standalone-fallbacks.db.test.ts`, the cut below, in the Ledger job of every pull
 *   request (`pnpm test`).
 *
 * So a pull request that breaks the fallback fails for the reason the nightly would.
 */
import {
  NOT_APPLICABLE,
  expectedGate,
  ownerDomainContext,
  partnerCut,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';
import type { DomainContext } from '@/server/domain/_shared';
import { trialBalance } from '@/server/domain/reports';

const ctx = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;

export const fallbackChecks: MatrixCheck[] = [
  {
    // FB-06 (SUBSCRIPTION_LIFECYCLE.md section 4.2): Ledger's own reports need no Pulse. The trial
    // balance answers in every configuration that has Ledger, whatever Pulse's state.
    surface: 'fallback:FB-06 own report',
    expected: (s) => (expectedGate(s, 'ledger') === 'locked' ? NOT_APPLICABLE : 'trial balance'),
    actual: async (org) => {
      const report = await trialBalance(ctx(org), '2026-11-30');
      return Array.isArray(report.rows) ? 'trial balance' : 'no rows';
    },
  },
];

/**
 * The pull request cut of FB-06: Ledger in full and view only (the report is read, so it answers in
 * both), Pulse in all four states: full, view only, locked and absent (never in the plan).
 */
export const FALLBACK_CONFIGURATIONS = partnerCut('ledger', ['F', 'V'], 'pulse');
