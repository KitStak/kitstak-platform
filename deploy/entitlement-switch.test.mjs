// node --test deploy/entitlement-switch.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  allowAllRecords,
  applyStep,
  cliSupportsFlags,
  commandFor,
  deleteCommandFor,
  describeStep,
  isProjectName,
  listCommandFor,
  parseArgs,
  planSwitch,
  plannedCommands,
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
        const names = plannedCommands(step)
          .flat()
          .filter((arg) => /^[A-Z][A-Z0-9_]+$/.test(arg) && arg !== 'DELETE');
        if (step.op === 'set') {
          assert.equal(commandFor(step)[2], ALLOW_ALL_KEY);
          assert.deepEqual(names, [ALLOW_ALL_KEY]);
        } else assert.deepEqual(names, [], 'a remove deletes one record by id, never by name');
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

  it('refuses a PROJECT_* name from secrets.env that is not a plain project name', () => {
    assert.equal(isProjectName('x;y'), false);
    for (const bad of ['x;y', 'crm;calc', 'crm & calc', '../crm', 'crm/x', 'CRM', 'a..b', '-crm', '$(x)'])
      assert.throws(
        () => plan(['--target', 'preview'], { ...WITH_PULSE, PROJECT_CRM: bad }),
        /will not pass to the shell/,
        bad,
      );
    assert.throws(
      () => plan(['--git-branch', 'r', '--clear'], { ...WITH_PULSE, PROJECT_LEDGER: 'ledger|x' }),
      /will not pass to the shell/,
    );
  });

  it('never puts a secrets.env value in a plan or a command', () => {
    const secrets = { ...WITH_PULSE, VERCEL_TEAM: 'kitstak' };
    const text = JSON.stringify(
      plan(['--target', 'production,preview,development'], secrets).steps.map((s) => [
        plannedCommands(s, ['--scope', secrets.VERCEL_TEAM]),
        describeStep(s),
      ]),
    );
    assert.ok(!text.includes(secrets.DB_PASSWORD));
    assert.ok(!text.includes(secrets.BETTER_AUTH_SECRET));
  });
});

describe('isProjectName', () => {
  it('accepts Vercel project names only', () => {
    for (const ok of ['crm', 'kitstak-crm', 'crew', 'a.b_c-1']) assert.equal(isProjectName(ok), true, ok);
    for (const bad of ['', 'CRM', 'crm;x', 'crm x', '../crm', 'crm/x', 'a..b', '.crm', undefined])
      assert.equal(isProjectName(bad), false, String(bad));
  });
});

describe('the Vercel commands', () => {
  const scope = ['--scope', 'kitstak'];
  const set = { project: 'crm', target: 'preview', gitBranch: 'r', op: 'set', value: '0' };

  it('a set is env add --force, scoped to the branch', () => {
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
    const whole = { ...set, target: 'production', gitBranch: null, value: '1' };
    assert.ok(!commandFor(whole).includes('--git-branch'));
  });

  it('records are listed and deleted through the API, by id, never with env rm', () => {
    assert.deepEqual(listCommandFor('prj_1', scope), [
      'api',
      '/v10/projects/prj_1/env',
      '--raw',
      '--scope',
      'kitstak',
    ]);
    assert.deepEqual(deleteCommandFor('prj_1', 'env_9'), [
      'api',
      '/v9/projects/prj_1/env/env_9',
      '-X',
      'DELETE',
      '--dangerously-skip-permissions',
      '--silent',
    ]);
    const rm = { ...set, op: 'remove', value: null };
    const planned = plannedCommands(rm, scope);
    assert.equal(planned.length, 2);
    assert.ok(planned.every((args) => args[0] === 'api'));
    assert.ok(!planned.flat().includes('rm'));
    assert.deepEqual(plannedCommands(set, scope), [commandFor(set, scope)]);
  });

  it('describes a whole target remove', () => {
    const step = { project: 'crm', target: 'production', gitBranch: null, op: 'remove', value: null };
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

describe('allowAllRecords', () => {
  const answer = (envs, extra = {}) => JSON.stringify({ envs, ...extra });

  it('keeps only the switch records, with targets and branch, never the value', () => {
    const records = allowAllRecords(
      answer([
        { id: 'a', key: ALLOW_ALL_KEY, target: ['preview'], gitBranch: null, value: '1', updatedAt: 5 },
        { id: 'b', key: ALLOW_ALL_KEY, target: 'production', value: '1', updatedAt: 6 },
        { id: 'c', key: ALLOW_ALL_KEY, target: ['preview'], gitBranch: 'r', value: '0', updatedAt: 7 },
        { id: 'd', key: 'DATABASE_URL', target: ['preview'], value: 'secret' },
      ]),
    );
    assert.deepEqual(records, [
      { id: 'a', targets: ['preview'], gitBranch: null, updatedAt: 5 },
      { id: 'b', targets: ['production'], gitBranch: null, updatedAt: 6 },
      { id: 'c', targets: ['preview'], gitBranch: 'r', updatedAt: 7 },
    ]);
    assert.ok(!JSON.stringify(records).includes('secret'));
  });

  it('throws on anything that is not a full list (vercel api exits 0 on a JSON error)', () => {
    assert.throws(() => allowAllRecords('{"error":{"code":"forbidden","message":"Not authorized"}}'));
    assert.throws(() => allowAllRecords('not json'));
    assert.throws(() => allowAllRecords(answer([], { pagination: { next: 123 } })), /paged/);
    assert.throws(
      () => allowAllRecords(answer([{ id: 'x;rm', key: ALLOW_ALL_KEY, target: ['preview'] }])),
      /usable id/,
    );
    assert.deepEqual(allowAllRecords(answer([], { pagination: { next: null } })), []);
  });
});

/**
 * A stand in for the Vercel CLI 65.14 on one project (prj_1), modelled on its source
 * (@vercel/cli-support dist/commands/env and chunks/chunk-QHR6TD34.js):
 * - `api /v10/projects/{id}/env` prints `{ envs }` (every key) and exits 0;
 * - `api /v9/projects/{id}/env/{envId} -X DELETE` deletes that record only;
 * - `env add --force` upserts the record whose key, target and Git branch match exactly;
 * - `env rm --git-branch b` asks for target and branch, and the API answers with the branch records
 *   AND the all-branches value. One match is removed without checking its branch (so the shared
 *   Preview value goes when the branch has none of its own); two matches are refused. applyStep
 *   must never call it.
 */
function fakeVercel(records) {
  const calls = [];
  let clock = 100;
  let nextId = 1;
  const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const run = (args) => {
    calls.push(args[0] === 'api' ? `api ${flag(args, '-X') ?? 'GET'}` : args.slice(0, 2).join(' '));
    if (args[0] === 'api' && args[1] === '/v10/projects/prj_1/env')
      return { status: 0, stdout: JSON.stringify({ envs: records }), output: '' };
    const del = /^\/v9\/projects\/prj_1\/env\/(.+)$/.exec(args[1] ?? '');
    if (args[0] === 'api' && del && flag(args, '-X') === 'DELETE') {
      const at = records.findIndex((r) => r.id === del[1]);
      if (at === -1) return { status: 1, stdout: '', output: 'Error 404' };
      records.splice(at, 1);
      return { status: 0, stdout: '', output: '' };
    }
    const key = args[2];
    const target = flag(args, '--environment');
    const branch = flag(args, '--git-branch');
    if (args[1] === 'add') {
      const own = records.find(
        (r) => r.key === key && r.target.includes(target) && (r.gitBranch ?? null) === branch,
      );
      clock += 1;
      if (own) Object.assign(own, { value: flag(args, '--value'), updatedAt: clock });
      else
        records.push({
          id: `env_new${nextId++}`,
          key,
          target: [target],
          gitBranch: branch,
          value: flag(args, '--value'),
          updatedAt: clock,
        });
      return { status: 0, stdout: '', output: 'Added' };
    }
    if (args[1] === 'rm') {
      const matches = records.filter(
        (r) =>
          r.key === key &&
          r.target.includes(target) &&
          (branch === null ? true : r.gitBranch === null || r.gitBranch === branch),
      );
      if (matches.length === 0)
        return { status: 1, stdout: '', output: `Error: Environment Variable ${key} was not found.` };
      if (matches.length > 1)
        return { status: 1, stdout: '', output: `Multiple Environment Variables match ${key}.` };
      records.splice(records.indexOf(matches[0]), 1);
      return { status: 0, stdout: '', output: 'Removed' };
    }
    return { status: 1, stdout: '', output: 'unexpected' };
  };
  return { run, calls, records };
}

const shared = () => ({
  id: 'env_shared',
  key: ALLOW_ALL_KEY,
  target: ['preview'],
  gitBranch: null,
  value: '1',
  updatedAt: 10,
});
const branchValue = () => ({
  id: 'env_branch',
  key: ALLOW_ALL_KEY,
  target: ['preview'],
  gitBranch: 't27-rehearsal',
  value: '0',
  updatedAt: 20,
});
const other = () => ({ id: 'env_db', key: 'DATABASE_URL', target: ['preview'], value: 'x', updatedAt: 1 });

describe('the fake Vercel CLI models env rm --git-branch as CLI 65.14 does', () => {
  it('env rm --git-branch on a branch with no value of its own deletes the shared Preview value', () => {
    const vercel = fakeVercel([shared()]);
    const args = ['env', 'rm', ALLOW_ALL_KEY, '--environment', 'preview', '--git-branch', 't27-rehearsal'];
    assert.equal(vercel.run(args).status, 0);
    assert.deepEqual(vercel.records, []);
    const both = fakeVercel([shared(), branchValue()]);
    assert.equal(both.run(args).status, 1, 'two matches: the CLI refuses, so a rollback could never clear');
  });
});

describe('applyStep (no network)', () => {
  const opts = { projectId: 'prj_1' };
  const clear = { project: 'crm', target: 'preview', gitBranch: 't27-rehearsal', op: 'remove', value: null };
  const enforce = { ...clear, op: 'set', value: '0' };
  const clearText =
    'crm (preview, branch t27-rehearsal): remove the branch value; the branch follows the Preview value again';

  it('branch --clear with no value of its own: already cleared, the shared Preview value untouched', () => {
    const vercel = fakeVercel([shared(), other()]);
    assert.deepEqual(applyStep(clear, vercel.run, opts), {
      state: 'absent',
      message: `${clearText}: already not set`,
    });
    assert.deepEqual(vercel.records, [shared(), other()]);
    assert.deepEqual(vercel.calls, ['api GET', 'api GET']);
  });

  it('branch --clear with a value of its own: deletes only that record, by id', () => {
    const vercel = fakeVercel([shared(), branchValue(), other()]);
    assert.deepEqual(applyStep(clear, vercel.run, opts), { state: 'done', message: `done: ${clearText}` });
    assert.deepEqual(vercel.records, [shared(), other()]);
    assert.deepEqual(vercel.calls, ['api GET', 'api DELETE', 'api GET']);
    assert.equal(applyStep(clear, vercel.run, opts).state, 'absent');
  });

  it('never calls env rm', () => {
    for (const records of [[shared()], [shared(), branchValue()], []]) {
      const vercel = fakeVercel(records);
      applyStep(clear, vercel.run, opts);
      assert.ok(!vercel.calls.includes('env rm'), JSON.stringify(vercel.calls));
    }
  });

  it('fails loudly when the shared Preview value is gone after the step', () => {
    const vercel = fakeVercel([shared(), branchValue()]);
    // An API that also drops the all-branches value on the delete.
    const run = (args) => {
      const result = vercel.run(args);
      if (args.includes('DELETE'))
        vercel.records.splice(
          vercel.records.findIndex((r) => r.id === 'env_shared'),
          1,
        );
      return result;
    };
    const result = applyStep(clear, run, opts);
    assert.equal(result.state, 'failed');
    assert.match(result.message, /all-branches Preview value is gone\. Every preview may now enforce/);
  });

  it('fails with the all-branches Preview message when a branch set rewrites the shared value', () => {
    const vercel = fakeVercel([shared()]);
    const run = (args) => {
      const result = vercel.run(args);
      if (args[1] === 'add') vercel.records[0].updatedAt = 999;
      return result;
    };
    const result = applyStep(enforce, run, opts);
    assert.equal(result.state, 'failed');
    assert.match(result.message, /all-branches Preview value is changed/);
  });

  it('checks the shared value before its own record: a branch set that overwrote the shared value instead of adding its own', () => {
    // The API upserts onto the all-branches record: the branch record never appears and the
    // shared value is rewritten. The operator must see the Preview message, not "not there".
    const vercel = fakeVercel([shared()]);
    const run = (args) => {
      if (args[1] !== 'add') return vercel.run(args);
      Object.assign(vercel.records[0], { value: '0', updatedAt: 500 });
      return { status: 0, stdout: '', output: 'Added' };
    };
    const result = applyStep(enforce, run, opts);
    assert.equal(result.state, 'failed');
    assert.match(result.message, /all-branches Preview value is changed\. Every preview may now enforce/);
    assert.doesNotMatch(result.message, /not there after env add/);
  });

  it('fails when a switch record on another target changed during the step', () => {
    const prod = { ...shared(), id: 'env_prod', target: ['production'] };
    const vercel = fakeVercel([shared(), prod]);
    const run = (args) => {
      const result = vercel.run(args);
      if (args[1] === 'add') vercel.records[1].updatedAt = 999;
      return result;
    };
    assert.match(applyStep(enforce, run, opts).message, /another ENTITLEMENTS_DEV_ALLOW_ALL record changed/);
  });

  it('branch --enforce then --clear round trip leaves the shared value as it was', () => {
    const vercel = fakeVercel([shared()]);
    assert.equal(applyStep(enforce, vercel.run, opts).state, 'done');
    assert.equal(vercel.records.length, 2);
    assert.deepEqual(vercel.records[0], shared());
    assert.equal(
      applyStep(enforce, vercel.run, opts).state,
      'done',
      'a second enforce replaces its own value',
    );
    assert.equal(vercel.records.length, 2);
    assert.equal(applyStep(clear, vercel.run, opts).state, 'done');
    assert.deepEqual(vercel.records, [shared()]);
  });

  it('a whole target remove deletes the target record by id, or reports it absent', () => {
    const step = { project: 'crm', target: 'production', gitBranch: null, op: 'remove', value: null };
    const prod = { ...shared(), id: 'env_prod', target: ['production'] };
    const vercel = fakeVercel([prod, shared()]);
    assert.equal(applyStep(step, vercel.run, opts).state, 'done');
    assert.deepEqual(vercel.records, [shared()]);
    assert.equal(applyStep(step, vercel.run, opts).state, 'absent');
    const previewWhole = { ...step, target: 'preview' };
    const withBranch = fakeVercel([shared(), branchValue()]);
    assert.equal(applyStep(previewWhole, withBranch.run, opts).state, 'done');
    assert.deepEqual(withBranch.records, [branchValue()], 'a whole target remove leaves branch values alone');
  });

  it('refuses to delete a record that also covers another target', () => {
    const step = { project: 'crm', target: 'preview', gitBranch: null, op: 'remove', value: null };
    const vercel = fakeVercel([{ ...shared(), target: ['preview', 'development'] }]);
    const result = applyStep(step, vercel.run, opts);
    assert.equal(result.state, 'failed');
    assert.match(result.message, /covers preview, development, not preview alone; not changed/);
    assert.equal(vercel.records.length, 1);
    assert.deepEqual(vercel.calls, ['api GET']);
  });

  it('refuses to set a record that covers several targets, and changes nothing', () => {
    // Recreated in the dashboard with all three environments ticked.
    const all = { ...shared(), id: 'env_all', target: ['production', 'preview', 'development'] };
    for (const target of ['preview', 'development']) {
      const step = { project: 'crm', target, gitBranch: null, op: 'set', value: '1' };
      const vercel = fakeVercel([{ ...all }]);
      const result = applyStep(step, vercel.run, opts);
      assert.equal(result.state, 'failed', target);
      assert.match(result.message, /covers production, preview, development, not .* alone; not changed/);
      assert.deepEqual(vercel.records, [all]);
      assert.deepEqual(vercel.calls, ['api GET'], 'no env add ran');
    }
  });

  it('refuses when two records match the target and branch', () => {
    const vercel = fakeVercel([branchValue(), { ...branchValue(), id: 'env_dup' }]);
    assert.match(applyStep(clear, vercel.run, opts).message, /2 records match/);
    assert.equal(vercel.records.length, 2);
  });

  it('a failed or unreadable listing changes nothing and is a failure', () => {
    const calls = [];
    const failing = (status, stdout) => (args) => {
      calls.push(args);
      return { status, stdout, output: '' };
    };
    for (const run of [failing(1, ''), failing(0, '{"error":{"code":"forbidden"}}'), failing(0, 'oops')]) {
      calls.length = 0;
      const result = applyStep(clear, run, opts);
      assert.equal(result.state, 'failed');
      assert.match(result.message, /not changed/);
      assert.equal(calls.length, 1, 'only the listing ran');
    }
  });

  it('a failed delete or env add is a failure', () => {
    const vercel = fakeVercel([shared(), branchValue()]);
    const noDelete = (args) =>
      args.includes('DELETE') ? { status: 1, stdout: '', output: '' } : vercel.run(args);
    assert.match(applyStep(clear, noDelete, opts).message, /deleting the record .* failed/);
    const noAdd = (args) => (args[1] === 'add' ? { status: 1, stdout: '', output: '' } : vercel.run(args));
    assert.match(applyStep(enforce, noAdd, opts).message, /vercel env add failed/);
  });

  it('fails when the value is not there after env add, or the record is still there after the delete', () => {
    const vercel = fakeVercel([shared(), branchValue()]);
    const ignoreDelete = (args) =>
      args.includes('DELETE') ? { status: 0, stdout: '', output: '' } : vercel.run(args);
    assert.match(applyStep(clear, ignoreDelete, opts).message, /still there after the delete/);
    const empty = fakeVercel([shared()]);
    const ignoreAdd = (args) => (args[1] === 'add' ? { status: 0, stdout: '', output: '' } : empty.run(args));
    assert.match(applyStep(enforce, ignoreAdd, opts).message, /not there after env add/);
  });

  it('needs a usable project id from the link folder', () => {
    const vercel = fakeVercel([shared()]);
    for (const projectId of [null, '', 'prj 1', 'prj;x'])
      assert.match(applyStep(clear, vercel.run, { projectId }).message, /no usable project id/);
    assert.deepEqual(vercel.calls, []);
  });
});
