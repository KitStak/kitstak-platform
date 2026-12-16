import { expect, it } from 'vitest';
import { hasBillingRole, isActiveRole, usesSeat } from '../../billing/src/server/roles';
import { decisions, inputs } from './role-inputs';
import core from './golden/core.json';
import baseline from './role-inputs.t10.json';

// T10 aa258414375efac852ec223989156b0ea9959580, clean checkout with workspace dependencies.
// From its packages/permissions/test directory, run the candidate capture against T10:
// ../node_modules/.bin/tsx -e "$(cat "$candidate/test/role-inputs.ts"); console.log(JSON.stringify(capture(),null,2))"
// The original pre-cutover golden files and §4.9 ACCEPTED_DIFFS remain independent.
type App = keyof typeof baseline;
const inherited: App[] = ['projects', 'crew', 'pulse', 'ledger'];
const readers: App[] = ['crm', ...inherited];

// §6.5 negative cases. These specific malformed memberships previously passed at
// least one check. Their only valid target is the frozen fully suspended decision.
// A changed regular membership or a new access grant always fails.
const denials = new Map<string, App[]>([
  ['deactivated:member,admin', ['crm', 'wms']],
  ['DEACTIVATED:member,admin', ['portal', ...readers, 'wms']],
  [' member , DeActivated:admin', ['portal', 'billing', ...readers]],
  ['member, deactivated:admin', ['billing', ...readers]],
  ['admin,deactivated:owner,member', ['billing', ...readers, 'wms']],
  ['owner,deactivated:admin', ['billing', ...readers, 'wms']],
  ['billing, DEACTIVATED:member', ['portal', 'billing']],
  ['guest, DeAcTiVaTeD:member, owner', ['portal', 'billing', ...readers, 'wms']],
  ['warehouse,deactivated:guest', ['billing', 'crew']],
  ['constructor', inherited],
  ['toString', inherited],
  ['__proto__', inherited],
]);

const actual = new Map(inputs.map((input) => [input, decisions(input)]));
it('retains the exact T10 input set for all seven apps and billing', () => {
  expect(Object.keys(baseline).sort()).toEqual(Object.keys(decisions('')).sort());
  expect(inputs).toHaveLength(40);
  expect(inputs).toEqual(expect.arrayContaining(Object.keys(core.access)));
  expect(actual.size).toBe(inputs.length);
  for (const groups of Object.values(baseline)) {
    expect(groups.flatMap((g) => g.inputs).sort()).toEqual([...inputs].sort());
  }
  for (const input of denials.keys()) expect(actual.has(input)).toBe(true);
});

it.each(Object.keys(baseline) as App[])(
  '%s preserves T10 decisions except exact fail-closed membership cases',
  (app) => {
    const frozen = new Map<string, unknown>();
    for (const group of baseline[app]) for (const input of group.inputs) frozen.set(input, group.access);
    const denied = frozen.get('deactivated:owner');
    expect(denied).toBeDefined();
    for (const [input, row] of actual) {
      const before = frozen.get(input);
      const label = app + ' ' + JSON.stringify(input);
      if (denials.get(input)?.includes(app)) {
        expect(before, label).not.toEqual(denied);
        expect(row[app], label).toEqual(denied);
      } else {
        expect(row[app], label).toEqual(before);
      }
    }
    for (const missing of [null, undefined]) expect(decisions(missing)[app]).toEqual(frozen.get(''));
  },
);

it('refuses billing and seats for a suspended entry anywhere in a role list', () => {
  for (const raw of inputs.filter((raw) => raw.toLowerCase().includes('deactivated:'))) {
    expect(isActiveRole(raw), raw).toBe(false);
    expect(hasBillingRole(raw), raw).toBe(false);
    expect(usesSeat(raw), raw).toBe(false);
    for (const billing of decisions(raw).billing) {
      expect(billing, raw).toMatchObject({
        canView: false,
        canManage: false,
        canAssignManagers: false,
        canStartTrial: false,
      });
    }
  }
  expect(hasBillingRole('member, billing')).toBe(true);
  expect(usesSeat('member, billing')).toBe(true);
});
