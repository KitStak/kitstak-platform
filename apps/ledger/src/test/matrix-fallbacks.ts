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
import { sql } from 'drizzle-orm';
import {
  NOT_APPLICABLE,
  expectedGate,
  ownerDomainContext,
  partnerCut,
  type MatrixCheck,
  type MatrixOrg,
} from '@kitstak/config-matrix';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { postManualEntry } from '@/server/domain/journal';
import { trialBalance } from '@/server/domain/reports';
import { ensureLedgerSetup } from '@/server/domain/setup';

const ctx = (org: MatrixOrg) => ownerDomainContext(org) as unknown as DomainContext;

/** The one entry the report is read from: rent of 1,234.56 paid from the bank, typed in Ledger. */
const RENT_CENTS = BigInt(123456);
const RENT = '1000 credit 123456, 6000 debit 123456';

/** Posts the entry the check reads. A suite passes it to the runner as `setup`. */
export async function setupFallbacks(org: MatrixOrg): Promise<void> {
  await ensureLedgerSetup(org.orgId);
  const accounts = await withOrg(org.orgId, () =>
    db.execute<{ id: string; number: string }>(
      sql`select id, number from ledger.accounts where org_id = ${org.orgId}::uuid and number in ('1000', '6000')`,
    ),
  );
  const account = (number: string) => accounts.rows.find((row) => row.number === number)!.id;
  await postManualEntry(ctx(org), {
    date: '2026-11-15',
    memo: 'Rent',
    lines: [
      { accountId: account('6000'), debitCents: RENT_CENTS, creditCents: BigInt(0), memo: null },
      { accountId: account('1000'), debitCents: BigInt(0), creditCents: RENT_CENTS, memo: null },
    ],
  });
}

export const fallbackChecks: MatrixCheck[] = [
  {
    // FB-06 (SUBSCRIPTION_LIFECYCLE.md section 4.2): Ledger's own reports need no Pulse. The trial
    // balance shows the posted entry in every configuration that has Ledger, whatever Pulse's state.
    surface: 'fallback:FB-06 own report',
    expected: (s) => (expectedGate(s, 'ledger') === 'locked' ? NOT_APPLICABLE : RENT),
    actual: async (org) => {
      const report = await trialBalance(ctx(org), '2026-11-30');
      const rows = report.rows.map((row) =>
        row.debitCents === '0'
          ? `${row.number} credit ${row.creditCents}`
          : `${row.number} debit ${row.debitCents}`,
      );
      return rows.join(', ') || 'an empty report';
    },
  },
];

/**
 * The pull request cut of FB-06: Ledger in full and view only (the report is read, so it answers in
 * both), Pulse in all four states: full, view only, locked and absent (never in the plan).
 */
export const FALLBACK_CONFIGURATIONS = partnerCut('ledger', ['F', 'V'], 'pulse');
