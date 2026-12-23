// CFG-10: the role contract runner reports every way a row can disagree with a check.
import { describe, expect, it } from 'vitest';
import { describeRoleContract, readRoleRow, type RoleVitestApi } from './runner';
import type { RoleRow } from './types';

const row: RoleRow = {
  id: 'ledger/test',
  app: 'ledger',
  proves: 'a test row',
  subject: { orgRole: 'member' },
  may: ['a.b.read'],
  mayNot: ['a.b.write'],
  holds: 1,
};
const askable = ['a.b.read', 'a.b.write', 'a.b.export'];
const holding =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);

/** Runs a suite with a stand in for Vitest and returns the messages of the expectations that failed. */
async function failures(rows: readonly RoleRow[], allows: (id: string) => boolean | Promise<boolean>) {
  const tests: (() => Promise<void> | void)[] = [];
  const failed: string[] = [];
  const api: RoleVitestApi = {
    describe: (_name, fn) => fn(),
    it: (_name, fn) => void tests.push(fn),
    expect: (actual, message) => ({
      toEqual: (expected) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failed.push(message ?? '');
      },
      toBe: (expected) => {
        if (actual !== expected) failed.push(message ?? '');
      },
    }),
  };
  describeRoleContract(api, { app: 'ledger', askable, rows, check: () => allows });
  for (const test of tests) await test();
  return failed;
}

describe('readRoleRow', () => {
  it('passes a row the check agrees with', async () => {
    expect(await readRoleRow(row, askable, holding('a.b.read'))).toEqual({
      refused: [],
      allowed: [],
      unaskable: [],
      held: ['a.b.read'],
    });
  });

  it('reports what the contract allows and the check refused', async () => {
    expect((await readRoleRow(row, askable, holding())).refused).toEqual(['a.b.read']);
  });

  it('reports what the contract refuses and the check allowed', async () => {
    expect((await readRoleRow(row, askable, holding('a.b.read', 'a.b.write'))).allowed).toEqual([
      'a.b.write',
    ]);
  });

  it('reports an id the check is never asked about, so a refusal cannot pass by accident', async () => {
    const result = await readRoleRow({ ...row, mayNot: ['a.b.purge'] }, askable, holding('a.b.read'));
    expect(result.unaskable).toEqual(['a.b.purge']);
  });

  it('waits for a check that answers later', async () => {
    const result = await readRoleRow(row, askable, async (id) => id === 'a.b.read');
    expect(result.held).toEqual(['a.b.read']);
  });
});

describe('describeRoleContract', () => {
  it('passes when the check holds exactly the row', async () => {
    expect(await failures([row], holding('a.b.read'))).toEqual([]);
  });

  it('fails when the subject gained a permission the row does not list', async () => {
    const failed = await failures([row], holding('a.b.read', 'a.b.export'));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('Held and not listed under may: a.b.export');
  });

  it('fails when the subject lost a permission, and when it gained a refused one', async () => {
    expect((await failures([row], holding())).join(' ')).toContain('may, but the check refused');
    expect((await failures([row], holding('a.b.read', 'a.b.write'))).join(' ')).toContain(
      'may not, but the check allowed',
    );
  });

  it('fails when an app has no rows at all', async () => {
    expect(await failures([], holding())).toEqual(['no contract rows for ledger']);
  });
});
