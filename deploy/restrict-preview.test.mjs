import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apps,
  targets,
  serviceUrl,
  bootstrap,
  migrationEnv,
  beginPreviewGuards,
  applyPreviewGuards,
} from './restrict-preview.mjs';
import { PREVIEW_REF, PRODUCTION_REF } from './preview-db.mjs';
const owner =
  'postgres://postgres.' + PREVIEW_REF + ':demo@aws-1-us-west-1.pooler.supabase.com:5432/postgres';
test('all service pooler connections preserve the Preview project and replace the owner', () => {
  for (const app of apps) {
    for (const key of ['DATABASE_URL', 'DIRECT_URL', 'DATABASE_URL_UNPOOLED']) {
      const url = new URL(serviceUrl(owner, app, key, 'synthetic'));
      assert.equal(url.username, 'kitstak_' + app + '.' + PREVIEW_REF);
      assert.equal(url.password, 'synthetic');
      assert.equal(url.port, key === 'DATABASE_URL' ? '6543' : '5432');
    }
  }
  for (const url of [
    owner.replace(PREVIEW_REF, PRODUCTION_REF),
    owner + '?host=other',
    owner.replace('west', 'east'),
  ])
    assert.throws(() => serviceUrl(url, 'crm', 'DATABASE_URL', 'test'));
  assert.throws(() => serviceUrl(owner, 'other', 'DATABASE_URL', 'test'));
});
test('never patch a mixed, branch-specific, custom or readable destination', () => {
  const entry = {
    key: 'DATABASE_URL',
    type: 'sensitive',
    target: ['preview'],
    id: 'fixture',
    updatedAt: 100,
  };
  const project = {
    id: 'project',
    name: 'crm',
    rootDirectory: 'apps/crm',
    ssoProtection: {},
    env: [entry, { ...entry, id: 'prod', target: ['production'] }],
  };
  assert.deepEqual(targets(project, 'crm'), [
    { id: 'fixture', key: 'DATABASE_URL', updatedAt: 100, comment: '' },
  ]);
  for (const override of [
    { target: ['production', 'preview'] },
    { type: 'plain' },
    { updatedAt: '100' },
    { updatedAt: undefined },
    { gitBranch: 'other' },
    { customEnvironmentIds: ['other'] },
    { target: ['production'] },
  ])
    assert.throws(() => targets({ ...project, env: [{ ...entry, ...override }] }, 'crm'));
  assert.throws(() => targets(project, 'wms'));
});
test('a variable of one git branch is left alone and never stands in for the shared one (F-166)', () => {
  const entry = {
    key: 'DATABASE_URL',
    type: 'sensitive',
    target: ['preview'],
    id: 'shared',
    updatedAt: 100,
  };
  const branch = { ...entry, id: 'branch', gitBranch: 'other', updatedAt: 200 };
  const project = (env) => ({ name: 'crm', rootDirectory: 'apps/crm', ssoProtection: {}, env });
  assert.deepEqual(
    targets(project([branch, entry]), 'crm').map((e) => e.id),
    ['shared'],
  );
  // Only the branch has one, or the shared one exists twice: still refused.
  assert.throws(() => targets(project([branch]), 'crm'));
  assert.throws(() => targets(project([branch, entry, { ...entry, id: 'again' }]), 'crm'));
  assert.throws(() => targets(project([branch, { ...entry, target: ['production', 'preview'] }]), 'crm'));
});

const portalProject = 'prj_KggeRswyUVKK5XwzkJgZRuz6KoiM';
const portalEntry = 'Np1aYPO8VuDo0CVB';
const portalUpdated = 1797479416035;

function fixture({ app = 'ledger', ready = false, fail, projectId = 'fixture', entries } = {}) {
  const calls = [];
  const env = (entries ?? [{ key: 'DATABASE_URL' }, { key: 'DIRECT_URL' }]).map((entry, index) => ({
    type: 'sensitive',
    target: ['preview'],
    id: 'entry-' + index,
    updatedAt: 1000 + index,
    comment: 'Preserve this note.',
    ...entry,
  }));
  const project = { id: projectId, name: app, rootDirectory: 'apps/' + app, ssoProtection: {}, env };
  const db = {
    async query(sql, values) {
      if (sql.startsWith('select')) {
        assert.deepEqual(values, ['kitstak_' + app]);
        return { rowCount: 1, rows: [{ ready }] };
      }
      calls.push('password');
      assert.match(sql, new RegExp('^alter role kitstak_' + app + " password '[a-f0-9]{72}'$", 'i'));
    },
  };
  const api = async (path, body) => {
    const endpoint = 'v9/projects/' + projectId;
    if (!body) {
      calls.push('GET');
      assert.equal(path, endpoint);
      return structuredClone(project);
    }
    const entry = env.find((e) => path === endpoint + '/env/' + e.id);
    assert.ok(entry, 'only patch planned project entries');
    calls.push(entry.key);
    assert.deepEqual(body.target, ['preview']);
    assert.equal(body.type, 'sensitive');
    assert.match(body.comment, /^Preserve this note\.\nKitStak Preview v1 ledger [a-f0-9]{32}$/);

    assert.equal(new URL(body.value).username, 'kitstak_' + app + '.' + PREVIEW_REF);
    assert.equal(new URL(body.value).port, entry.key === 'DATABASE_URL' ? '6543' : '5432');
    if (fail === entry.key) throw Error('patch failed');
    entry.updatedAt++;
    if (fail !== 'lost comment') entry.comment = body.comment;
    return structuredClone(entry);
  };
  const verify = async (url, role) => {
    const action = new URL(url).port === '6543' ? 'login' : 'direct login';
    calls.push(action);
    assert.equal(role, 'kitstak_' + app);
    assert.equal(new URL(url).username, role + '.' + PREVIEW_REF);
    if (fail === action) throw Error('login failed');
  };
  const run = (planned = targets(project, app)) => {
    const password = 'a'.repeat(72);
    return bootstrap(
      { db, api, verify, owner },
      {
        app,
        password,
        entries: planned,
        projectId,
        url: serviceUrl(owner, app, 'DATABASE_URL', password),
      },
    );
  };
  return { calls, env, project, run };
}

test('targets retain non-secret metadata and put the transaction pool last', () => {
  const { project, env } = fixture();
  assert.deepEqual(targets(project, 'ledger'), [
    { id: 'entry-1', key: 'DIRECT_URL', updatedAt: 1001, comment: 'Preserve this note.' },
    { id: 'entry-0', key: 'DATABASE_URL', updatedAt: 1000, comment: 'Preserve this note.' },
  ]);
  for (const entry of env) {
    assert.throws(() => targets({ ...project, env: [...env, { ...entry, id: 'duplicate' }] }, 'ledger'));
  }
});

test('an unconfirmed legacy role checkpoint requires review without rotating the password', async () => {
  const { calls, run } = fixture({ ready: true });
  await assert.rejects(run(), /Legacy checkpoint requires review/);
  assert.deepEqual(calls, ['GET']);
});

test('verify the pool before publishing and never mark an incomplete run ready', async () => {
  const badLogin = fixture({ fail: 'login' });
  await assert.rejects(badLogin.run(), /login failed/);
  assert.deepEqual(badLogin.calls, ['GET', 'password', 'login']);
  const badDirect = fixture({ fail: 'direct login' });
  await assert.rejects(badDirect.run(), /login failed/);
  assert.deepEqual(badDirect.calls, ['GET', 'password', 'login', 'direct login']);
  const lost = fixture({ fail: 'lost comment' });
  await assert.rejects(lost.run(), /Missing Preview checkpoint/);
  assert.deepEqual(lost.calls.slice(-2), ['DIRECT_URL', 'GET']);
  const failed = fixture({ fail: 'DATABASE_URL' });
  await assert.rejects(failed.run(), /patch failed/);
  assert.deepEqual(
    failed.calls.filter((c) => c !== 'GET'),
    ['password', 'login', 'direct login', 'DIRECT_URL', 'DATABASE_URL'],
  );
  assert.equal(failed.env[0].comment, 'Preserve this note.');
  assert.notEqual(failed.env[1].comment, failed.env[0].comment);
  failed.calls.length = 0;
  await assert.rejects(failed.run(), /Partial Preview checkpoint/);
  assert.deepEqual(failed.calls, ['GET']);
});

test('the final marker prevents rotation, but only if every sibling has the same generation', async () => {
  const { calls, run, env } = fixture();
  await run();
  assert.equal(calls[0], 'GET');
  assert.equal(calls.at(-1), 'GET');
  assert.deepEqual(
    calls.filter((c) => c !== 'GET'),
    ['password', 'login', 'direct login', 'DIRECT_URL', 'DATABASE_URL'],
  );
  for (const key of ['DIRECT_URL', 'DATABASE_URL']) assert.equal(calls[calls.indexOf(key) + 1], 'GET');
  assert.equal(env[0].comment, env[1].comment);
  const legacy = fixture({ ready: true, entries: env });
  await legacy.run();
  assert.deepEqual(legacy.calls, ['GET']);
  const other = fixture();
  await other.run();
  assert.notEqual(other.env[0].comment, env[0].comment);
  calls.length = 0;
  await run();
  assert.deepEqual(calls, ['GET']);
  for (const comment of ['', other.env[0].comment]) {
    calls.length = 0;
    env[1].comment = comment;
    await assert.rejects(run(), /Inconsistent Preview checkpoints/);
    assert.deepEqual(calls, ['GET']);
  }
});

test('all three Preview URLs receive the same marker and both direct logins are checked', async () => {
  const { run, calls, env } = fixture({
    entries: ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'DIRECT_URL'].map((key) => ({ key })),
  });
  await run();
  assert.deepEqual(
    calls.filter((c) => c !== 'GET'),
    [
      'password',
      'login',
      'direct login',
      'DIRECT_URL',
      'direct login',
      'DATABASE_URL_UNPOOLED',
      'DATABASE_URL',
    ],
  );
  assert.equal(new Set(env.map((e) => e.comment)).size, 1);
  env[0].comment += ' edited';
  calls.length = 0;
  await assert.rejects(run(), /Partial Preview checkpoint/);
  assert.deepEqual(calls, ['GET']);
});

test('reject changed settings before rotating a login', async () => {
  const { project, env, calls, run } = fixture();
  const planned = targets(project, 'ledger');
  env[0].updatedAt++;
  await assert.rejects(run(planned), /Preview settings changed/);
  assert.deepEqual(calls, ['GET']);
});

test('adopt only the known Portal Preview patch, without rotating the login', async () => {
  const primary = { key: 'DATABASE_URL', id: portalEntry, updatedAt: portalUpdated };
  const expected = { app: 'portal', projectId: portalProject, entries: [primary] };
  const { calls, run } = fixture(expected);
  await run();
  assert.deepEqual(calls, ['GET']);
  for (const change of [
    { projectId: 'other' },
    { ready: true, entries: [{ ...primary, updatedAt: portalUpdated + 1 }] },
    { entries: [{ ...primary, id: 'other', comment: 'KitStak Preview v1 portal ' + 'a'.repeat(32) }] },
    { entries: [{ ...primary, id: 'other' }] },
    { entries: [{ ...primary, updatedAt: portalUpdated + 1 }] },
    { entries: [primary, { key: 'DIRECT_URL' }] },
  ]) {
    const mismatch = fixture({ ...expected, ...change });
    await assert.rejects(mismatch.run(), /Portal checkpoint changed/);
    assert.deepEqual(mismatch.calls, ['GET']);
  }
});
test('CRM migration uses disposable auth configuration and the reviewed Preview database only', () => {
  const config = migrationEnv(owner);
  assert.equal(config.DATABASE_URL_UNPOOLED, owner);
  assert.equal(config.DIRECT_URL, owner);
  assert.equal(config.DATABASE_URL, owner);
  assert.equal(config.BETTER_AUTH_URL, 'http://localhost:3000');
  assert.ok(config.BETTER_AUTH_SECRET.length >= 32);
  assert.notEqual(config.BETTER_AUTH_SECRET, migrationEnv(owner).BETTER_AUTH_SECRET);
  assert.equal(config.PREVIEW_VERCEL_TOKEN, undefined);
});

test('only the protected Preview pool can enable the transaction-local deny policy', async () => {
  const calls = [];
  const db = { query: async (sql) => calls.push(sql) };
  for (const invalid of [
    owner.replace(PREVIEW_REF, PRODUCTION_REF),
    owner.replace(PREVIEW_REF, 'unknown'),
    '',
  ]) {
    await assert.rejects(beginPreviewGuards(db, invalid), /Unexpected guard target/);
  }
  assert.deepEqual(calls, []);
  await beginPreviewGuards(db, owner);
  assert.deepEqual(calls, [
    'begin',
    "set local lock_timeout='5s'",
    "set local kitstak.preview_quarantine='crm-149'",
  ]);
});

test('confirm a deny policy per extra table before committing the Preview transaction', async () => {
  const sql = '$tables$' + '{"crm":"workspaces"}' + '$tables$';
  for (const sealed of [[], [true], [false], [true, true]]) {
    const calls = [];
    const db = {
      query: async (statement) => {
        calls.push(statement);
        return { rows: sealed.map((value) => ({ sealed: value })) };
      },
    };
    const result = applyPreviewGuards(db, owner, [{ name: 'runtime', sql }]);
    if (sealed.length > 1 || sealed.includes(false)) {
      await assert.rejects(result, /Unexpected CRM quarantine/);
      assert.equal(calls.at(-1), 'rollback');
      assert.ok(!calls.includes('commit'));
    } else {
      await result;
      assert.equal(calls.at(-1), 'commit');
    }
    assert.equal(calls[2], "set local kitstak.preview_quarantine='crm-149'");
    assert.equal(calls[3], sql);
  }
});
