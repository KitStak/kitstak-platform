/**
 * The role contract runner (CONFIGURATION_MATRIX.md section 4.1, CFG-10). An app's test hands in its
 * real central check (`crmAllows`, the WMS `allows`, `orgAllows` and `projectAllows`, `pulseAllows`,
 * `crewAllows`, `ledgerAllows`, `portalAllows`) and the registry ids that check can be asked about;
 * the runner puts every row of the contract for that app through it.
 *
 * Usage, in an app's `role-contract.test.ts`:
 *
 *   import * as vitest from 'vitest';
 *   describeRoleContract(vitest, { app: 'ledger', askable, check: (row) => (id) => ... });
 *
 * The Vitest functions are passed in rather than imported, so the runner always uses the instance
 * that runs the file (the same rule as `describeMatrix`).
 */
import { ROLE_CONTRACT } from './contract';
import type { RoleApp, RoleRow } from './types';

type Answer = boolean | Promise<boolean>;

export interface RoleContractSuite {
  readonly app: RoleApp;
  /** Every registry id the app's central check can be asked about, for all rows or per row. */
  readonly askable: readonly string[] | ((row: RoleRow) => readonly string[]);
  /** The app's real check for the subject of one row. It resolves the subject the way the app does. */
  readonly check: (row: RoleRow) => (permission: string) => Answer;
  /** Default: the rows of `ROLE_CONTRACT` for this app. */
  readonly rows?: readonly RoleRow[];
}

/** The part of the Vitest API the runner uses. */
export interface RoleVitestApi {
  readonly describe: (name: string, fn: () => void) => void;
  readonly it: (name: string, fn: () => Promise<void> | void) => void;
  readonly expect: (
    actual: unknown,
    message?: string,
  ) => { toEqual(expected: unknown): void; toBe(expected: unknown): void };
}

export interface RoleRowResult {
  /** Ids the contract allows that the check refused. */
  readonly refused: readonly string[];
  /** Ids the contract refuses that the check allowed. */
  readonly allowed: readonly string[];
  /** Ids of `may` or `mayNot` the app's check cannot be asked about: the row would prove nothing. */
  readonly unaskable: readonly string[];
  /** Every askable id the subject holds, sorted. */
  readonly held: readonly string[];
}

/** One row against one check. Kept apart from Vitest so it is unit tested. */
export async function readRoleRow(
  row: RoleRow,
  askable: readonly string[],
  allows: (permission: string) => Answer,
): Promise<RoleRowResult> {
  const held: string[] = [];
  for (const id of [...new Set(askable)].sort()) if (await allows(id)) held.push(id);
  const known = new Set(askable);
  return {
    refused: row.may.filter((id) => !held.includes(id)),
    allowed: row.mayNot.filter((id) => held.includes(id)),
    unaskable: [...row.may, ...row.mayNot].filter((id) => !known.has(id)),
    held,
  };
}

export function describeRoleContract(vitest: RoleVitestApi, suite: RoleContractSuite): void {
  const { describe, it, expect } = vitest;
  const rows = suite.rows ?? ROLE_CONTRACT.filter((row) => row.app === suite.app);
  describe(`role contract: ${suite.app} (CONFIGURATION_MATRIX.md section 4.1)`, () => {
    it('has rows to run', () => {
      expect(rows.length > 0, `no contract rows for ${suite.app}`).toBe(true);
    });
    for (const row of rows) {
      it(`${row.id}: ${row.proves}`, async () => {
        const askable = typeof suite.askable === 'function' ? suite.askable(row) : suite.askable;
        const result = await readRoleRow(row, askable, suite.check(row));
        expect(result.unaskable, `${row.id} names ids the ${suite.app} check never answers`).toEqual([]);
        expect(result.refused, `${row.id} may, but the check refused`).toEqual([]);
        expect(result.allowed, `${row.id} may not, but the check allowed`).toEqual([]);
        const extra = result.held.filter((id) => !row.may.includes(id));
        expect(
          result.held.length,
          `${row.id} holds ${result.held.length} permissions, the contract says ${row.holds}. ` +
            `Held and not listed under may: ${extra.join(', ') || 'none'}`,
        ).toBe(row.holds);
      });
    }
  });
}
