// node --test deploy/entitlement-switch.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyStep,
  variableNotFound,
  cliSupportsFlags,
  commandFor,
  describeStep,
  listCommandFor,
  parseArgs,
  planSwitch,
} from './entitlement-switch.mjs';
import {
  ALLOW_ALL_KEY,
  PRODUCTION,
  PUBLIC,
  allowAllEntry,
  enforcementFor,
  enforcementSummary,
  planTargets,
  productProjects,
} from './env-targets.mjs';

const PROJECTS = {
  PROJECT_PORTAL: 'portal',
  PROJECT_CRM: 'crm',
  PROJECT_WMS: 'wms',
  PROJECT_PROJECTS: 'projects',
  // Values push-env reads but the switch must never use or print.
  DB_PASSWORD: 'never-printed-db-password',
  BETTER_AUTH_SECRET: 'never-printed-auth-secret',
};
const WITH_PULSE = { ...PROJECTS, URL_PULSE: 'https://pulse.example.com', PROJECT_PULSE: 'pulse' };
const SEVEN = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];

const values = (secrets) =>
  Object.fromEntries(planTargets(allowAllEntry(secrets), secrets).map((t) => [t.target, t.value]));

describe('enforcementFor and allowAllEntry (push-env.mjs)', () => {
  it('keeps every target open by default', () => {
    assert.deepEqual(enforcementFor({}), { production: false, preview: false, development: false });
    assert.deepEqual(allowAllEntry({}), [ALLOW_ALL_KEY, '1', PUBLIC]);
    assert.deepEqual(values({}), { production: '1', preview: '1', development: '1' });
  });

  it('PREVIEW_ENFORCE_ENTITLEMENTS=1 removes the switch from preview and development only', () => {
    const secrets = { PREVIEW_ENFORCE_ENTITLEMENTS: '1' };
    assert.deepEqual(enforcementFor(secrets), { production: false, preview: true, development: true });
    assert.deepEqual(allowAllEntry(secrets), [ALLOW_ALL_KEY, '1', PRODUCTION]);
    assert.deepEqual(values(secrets), { production: '1', preview: null, development: null });
  });

  it('ENFORCE_ENTITLEMENTS=1 still governs production and enforces everywhere', () => {
    for (const secrets of [
      { ENFORCE_ENTITLEMENTS: '1' },
      { ENFORCE_ENTITLEMENTS: '1', PREVIEW_ENFORCE_ENTITLEMENTS: '1' },
    ]) {
      assert.deepEqual(enforcementFor(secrets), { production: true, preview: true, development: true });
      assert.deepEqual(values(secrets), { production: null, preview: null, development: null });
    }
  });

  it('reads only the exact value 1 as on', () => {
    for (const raw of ['0', 'true', 'yes', '', ' 1']) {
      assert.deepEqual(values({ ENFORCE_ENTITLEMENTS: raw, PREVIEW_ENFORCE_ENTITLEMENTS: raw }), {
        production: '1',
        preview: '1',
        development: '1',
      });
    }
  });

  it('prints which targets enforce', () => {
    assert.match(
      enforcementSummary({}),
      /^Entitlements not enforced: ENTITLEMENTS_DEV_ALLOW_ALL=1 on production, preview, development/,
    );
    assert.equal(
      enforcementSummary({ PREVIEW_ENFORCE_ENTITLEMENTS: '1' }),
      'Entitlements enforced on preview, development (ENTITLEMENTS_DEV_ALLOW_ALL removed there); not enforced on production (ENTITLEMENTS_DEV_ALLOW_ALL=1).',
    );
    assert.match(
      enforcementSummary({ ENFORCE_ENTITLEMENTS: '1' }),
      /^Entitlements enforced on production, preview, development: .* removed everywhere/,
    );
  });
});

describe('productProjects', () => {
  it('lists the projects push-env gives the switch, Pulse only when both keys are set', () => {
    assert.deepEqual(productProjects(PROJECTS), ['portal', 'crm', 'wms', 'projects', 'crew', 'ledger']);
    assert.deepEqual(productProjects({ ...PROJECTS, PROJECT_PULSE: 'pulse' }), [
      'portal',
      'crm',
      'wms',
      'projects',
      'crew',
      'ledger',
    ]);
    assert.deepEqual(productProjects(WITH_PULSE), SEVEN);
    assert.deepEqual(
      productProjects({
        ...WITH_PULSE,
        PROJECT_CREW: 'kitstak-crew',
        PROJECT_LEDGER: 'kitstak-ledger',
      }).slice(5),
      ['kitstak-crew', 'kitstak-ledger'],
    );
  });

  it('refuses when a required project name is missing', () => {
    assert.throws(
      () => productProjects({ PROJECT_PORTAL: 'portal' }),
      /PROJECT_CRM, PROJECT_WMS, PROJECT_PROJECTS missing/,
    );
  });
});

describe('parseArgs', () => {
  it('reads a whole target run and puts the targets in a fixed order', () => {
    assert.deepEqual(parseArgs(['--target', 'development,preview']), {
      targets: ['preview', 'development'],
      gitBranch: null,
      branchAction: null,
      projects: [],
      apply: false,
    });
    assert.equal(parseArgs(['--target', 'production', '--apply']).apply, true);
  });

  it('reads a branch run', () => {
    assert.deepEqual(parseArgs(['--git-branch', 'mike/t27-rehearsal', '--enforce', '--project', 'crm']), {
      targets: null,
      gitBranch: 'mike/t27-rehearsal',
      branchAction: 'enforce',
      projects: ['crm'],
      apply: false,
    });
    assert.equal(parseArgs(['--git-branch', 't27-rehearsal', '--clear']).branchAction, 'clear');
  });

  it('needs an explicit target or branch: production is never the default', () => {
    assert.throws(() => parseArgs([]), /Name the target/);
    assert.throws(() => parseArgs(['--apply']), /Name the target/);
  });

  it('refuses mixed, unknown or unsafe input', () => {
    assert.throws(() => parseArgs(['--target', 'preview', '--git-branch', 'x', '--enforce']), /not both/);
    assert.throws(() => parseArgs(['--target', 'staging']), /Unknown target 'staging'/);
    assert.throws(() => parseArgs(['--target', 'preview', '--enforce']), /--git-branch only/);
    assert.throws(() => parseArgs(['--git-branch', 'x']), /--enforce or --clear/);
    assert.throws(
      () => parseArgs(['--git-branch', 'x', '--enforce', '--clear']),
      /one of --enforce or --clear/,
    );
    assert.throws(() => parseArgs(['--git-branch', 'main', '--enforce']), /production branch/);
    assert.throws(() => parseArgs(['--git-branch', 'x;rm -rf /', '--enforce']), /not a branch name/);
    assert.throws(() => parseArgs(['--git-branch', 'a..b', '--enforce']), /not a branch name/);
    assert.throws(() => parseArgs(['--target', 'preview', '--project', 'crm&calc']), /not a project name/);
    assert.throws(() => parseArgs(['--target']), /needs a value/);
    assert.throws(() => parseArgs(['--target', 'preview', '--value', '1']), /Unknown argument '--value'/);
  });
});

describe('planSwitch', () => {
  const plan = (argv, secrets = WITH_PULSE) => planSwitch(parseArgs(argv), secrets);

  it('touches only ENTITLEMENTS_DEV_ALLOW_ALL', () => {
    for (const argv of [
      ['--target', 'production,preview,development'],
      ['--git-branch', 'r', '--enforce'],
      ['--git-branch', 'r', '--clear'],
    ])
      for (const step of plan(argv).steps) {
        const args = commandFor(step);
        assert.equal(args[2], ALLOW_ALL_KEY);
        assert.equal(args.filter((arg) => /^[A-Z][A-Z0-9_]+$/.test(arg)).length, 1);
      }
  });

  it('with PREVIEW_ENFORCE_ENTITLEMENTS=1 removes the switch from preview on all seven projects and leaves production alone', () => {
    const secrets = { ...WITH_PULSE, PREVIEW_ENFORCE_ENTITLEMENTS: '1' };
    const { projects, steps } = plan(['--target', 'preview,development'], secrets);
    assert.deepEqual(projects, SEVEN);
    assert.equal(steps.length, 14);
    assert.ok(steps.every((s) => s.op === 'remove' && s.value === null && s.gitBranch === null));
    assert.ok(steps.every((s) => s.target !== 'production'));
  });

  it('production follows ENFORCE_ENTITLEMENTS: activation removes, rollback sets 1', () => {
    const on = plan(['--target', 'production'], { ...WITH_PULSE, ENFORCE_ENTITLEMENTS: '1' }).steps;
    assert.equal(on.length, 7);
    assert.ok(on.every((s) => s.target === 'production' && s.op === 'remove'));
    const off = plan(['--target', 'production'], { ...WITH_PULSE, PREVIEW_ENFORCE_ENTITLEMENTS: '1' }).steps;
    assert.ok(off.every((s) => s.target === 'production' && s.op === 'set' && s.value === '1'));
  });

  it('preview rollback (no PREVIEW_ENFORCE_ENTITLEMENTS) sets 1 on preview and development', () => {
    const steps = plan(['--target', 'preview,development'], WITH_PULSE).steps;
    assert.ok(steps.every((s) => s.op === 'set' && s.value === '1'));
    assert.deepEqual([...new Set(steps.map((s) => s.target))], ['preview', 'development']);
  });

  it('a branch run enforces with 0, scoped to that branch on preview, whatever secrets.env says', () => {
    for (const secrets of [WITH_PULSE, { ...WITH_PULSE, ENFORCE_ENTITLEMENTS: '1' }]) {
      const { steps } = plan(['--git-branch', 't27-rehearsal', '--enforce'], secrets);
      assert.equal(steps.length, 7);
      assert.ok(
        steps.every(
          (s) =>
            s.target === 'preview' && s.gitBranch === 't27-rehearsal' && s.op === 'set' && s.value === '0',
        ),
      );
    }
    const cleared = plan(['--git-branch', 't27-rehearsal', '--clear']).steps;
    assert.ok(
      cleared.every((s) => s.target === 'preview' && s.gitBranch === 't27-rehearsal' && s.op === 'remove'),
    );
  });

  it('--project limits the run, in project order, and refuses an unknown project', () => {
    assert.deepEqual(
      plan(['--git-branch', 'r', '--enforce', '--project', 'ledger', '--project', 'crm']).projects,
      ['crm', 'ledger'],
    );
    assert.throws(
      () => plan(['--target', 'preview', '--project', 'web']),
      /Not a product project of deploy\/secrets.env: web/,
    );
  });

  it('never puts a secrets.env value in a plan or a command', () => {
    const secrets = { ...WITH_PULSE, VERCEL_TEAM: 'kitstak' };
    const text = JSON.stringify(
      plan(['--target', 'production,preview,development'], secrets).steps.map((s) => [
        commandFor(s),
        describeStep(s),
      ]),
    );
    assert.ok(!text.includes(secrets.DB_PASSWORD));
    assert.ok(!text.includes(secrets.BETTER_AUTH_SECRET));
  });
});

describe('commandFor and listCommandFor', () => {
  it('builds the branch scoped add, rm and ls commands', () => {
    const scope = ['--scope', 'kitstak'];
    const set = { project: 'crm', target: 'preview', gitBranch: 'r', op: 'set', value: '0' };
    assert.deepEqual(commandFor(set, scope), [
      'env',
      'add',
      ALLOW_ALL_KEY,
      '--environment',
      'preview',
      '--git-branch',
      'r',
      '--value',
      '0',
      '--no-sensitive',
      '--force',
      '--yes',
      '--scope',
      'kitstak',
    ]);
    const rm = { ...set, op: 'remove', value: null };
    assert.deepEqual(commandFor(rm), [
      'env',
      'rm',
      ALLOW_ALL_KEY,
      '--environment',
      'preview',
      '--git-branch',
      'r',
      '--yes',
    ]);
    assert.deepEqual(listCommandFor(rm), ['env', 'ls', '--environment', 'preview', '--git-branch', 'r']);
  });

  it('a whole target command has no branch', () => {
    const step = { project: 'crm', target: 'production', gitBranch: null, op: 'remove', value: null };
    assert.deepEqual(commandFor(step), ['env', 'rm', ALLOW_ALL_KEY, '--environment', 'production', '--yes']);
    assert.equal(describeStep(step), `crm (production): remove ${ALLOW_ALL_KEY}; enforces`);
  });
});

describe('cliSupportsFlags', () => {
  it('needs Vercel CLI 64.6.0 or later', () => {
    assert.equal(cliSupportsFlags('Vercel CLI 65.14.0\n65.14.0'), true);
    assert.equal(cliSupportsFlags('64.6.0'), true);
    assert.equal(cliSupportsFlags('64.5.9'), false);
    assert.equal(cliSupportsFlags('39.1.0'), false);
    assert.equal(cliSupportsFlags('no version'), false);
  });
});

/**
 * A stand in for the Vercel CLI on one project: records of `{ target, gitBranch }` for
 * ENTITLEMENTS_DEV_ALLOW_ALL. Like the CLI may, `env ls --git-branch` lists the all-branches Preview
 * value too. `env rm` removes only an exact match and otherwise fails with "not found".
 */
function fakeVercel(records) {
  const calls = [];
  const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const run = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    const target = flag(args, '--environment');
    const branch = flag(args, '--git-branch');
    if (args[1] === 'ls') {
      const shown = records.filter(
        (r) => r.target === target && (r.gitBranch === null || r.gitBranch === branch),
      );
      return {
        status: 0,
        output: `name value environments created\n${shown.map((r) => `${ALLOW_ALL_KEY}  Encrypted  ${target}  1d ago`).join('\n')}`,
      };
    }
    if (args[1] === 'rm') {
      const at = records.findIndex((r) => r.target === target && r.gitBranch === branch);
      if (at === -1)
        return {
          status: 1,
          output: `Error: Environment Variable ${ALLOW_ALL_KEY} was not found.`,
        };
      records.splice(at, 1);
      return { status: 0, output: 'Removed Environment Variable' };
    }
    if (args[1] === 'add') {
      if (!records.some((r) => r.target === target && r.gitBranch === branch))
        records.push({ target, gitBranch: branch });
      return { status: 0, output: 'Added Environment Variable' };
    }
    return { status: 1, output: 'unexpected' };
  };
  return { run, calls, records };
}

describe('applyStep (no network)', () => {
  const clear = { project: 'crm', target: 'preview', gitBranch: 't27-rehearsal', op: 'remove', value: null };
  const enforce = { ...clear, op: 'set', value: '0' };

  it('branch --clear with only the all-branches Preview value: already not set, the Preview value stays', () => {
    const vercel = fakeVercel([{ target: 'preview', gitBranch: null }]);
    assert.deepEqual(applyStep(clear, vercel.run), {
      state: 'absent',
      message:
        'crm (preview, branch t27-rehearsal): remove the branch value; the branch follows the Preview value again: already not set',
    });
    assert.deepEqual(vercel.calls, ['env rm']);
    assert.deepEqual(vercel.records, [{ target: 'preview', gitBranch: null }]);
  });

  it('branch --clear with no value at all: already not set', () => {
    const vercel = fakeVercel([]);
    assert.equal(applyStep(clear, vercel.run).state, 'absent');
    assert.deepEqual(vercel.calls, ['env rm']);
  });

  it('branch --clear with a branch value and the all-branches value: removes only the branch value', () => {
    const vercel = fakeVercel([
      { target: 'preview', gitBranch: null },
      { target: 'preview', gitBranch: 't27-rehearsal' },
    ]);
    assert.equal(applyStep(clear, vercel.run).state, 'done');
    assert.deepEqual(vercel.records, [{ target: 'preview', gitBranch: null }]);
    assert.equal(applyStep(clear, vercel.run).state, 'absent');
  });

  it('branch --enforce then --clear round trip', () => {
    const vercel = fakeVercel([{ target: 'preview', gitBranch: null }]);
    assert.equal(applyStep(enforce, vercel.run).state, 'done');
    assert.equal(vercel.records.length, 2);
    assert.equal(applyStep(clear, vercel.run).state, 'done');
    assert.deepEqual(vercel.records, [{ target: 'preview', gitBranch: null }]);
  });

  it('any other env rm error stays a failure', () => {
    const run = () => ({ status: 1, output: 'Error: You are not authorized to access this project.' });
    assert.deepEqual(applyStep(clear, run), {
      state: 'failed',
      message:
        'crm (preview, branch t27-rehearsal): remove the branch value; the branch follows the Preview value again: vercel env rm failed.',
    });
  });

  it('a whole target remove lists first and skips when the variable is not there', () => {
    const step = { project: 'crm', target: 'production', gitBranch: null, op: 'remove', value: null };
    const empty = fakeVercel([]);
    assert.equal(applyStep(step, empty.run).state, 'absent');
    assert.deepEqual(empty.calls, ['env ls']);
    const set = fakeVercel([{ target: 'production', gitBranch: null }]);
    assert.equal(applyStep(step, set.run).state, 'done');
    assert.deepEqual(set.calls, ['env ls', 'env rm']);
    assert.equal(applyStep(step, () => ({ status: 1, output: '' })).state, 'failed');
  });

  it('a failed env add is a failure, never read as absent', () => {
    const step = { project: 'crm', target: 'production', gitBranch: null, op: 'set', value: '1' };
    assert.equal(applyStep(step, () => ({ status: 1, output: 'Error: not found' })).state, 'failed');
  });
});

describe('variableNotFound', () => {
  it('reads only the CLI message for a missing variable as already cleared', () => {
    // The wording of Vercel CLI 65 (`env rm`, reason env_not_found).
    assert.equal(variableNotFound('Error: Environment Variable was not found.'), true);
    assert.equal(variableNotFound(`Error: Environment Variable ${ALLOW_ALL_KEY} was not found.`), true);
    assert.equal(variableNotFound('{"status":"error","reason":"env_not_found"}'), true);
  });

  it('a missing project, team or scope is a failure, never "already not set"', () => {
    for (const output of [
      'Error: Project not found',
      'Error: Team not found.',
      'Error: Scope not found',
      'Error: The specified scope does not exist',
      'Error: Project "crm" not found. Environment Variable was not found.',
      'Error: not found',
      '',
    ])
      assert.equal(variableNotFound(output), false, output);
  });

  it('applyStep reports a missing project, team or scope as failed for a branch --clear', () => {
    const step = { project: 'crm', target: 'preview', gitBranch: 't27-rehearsal', op: 'remove', value: null };
    for (const output of ['Error: Project not found', 'Error: Team not found.', 'Error: Scope not found'])
      assert.equal(applyStep(step, () => ({ status: 1, output })).state, 'failed', output);
  });
});
