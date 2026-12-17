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
  const entry = { key: 'DATABASE_URL', type: 'sensitive', target: ['preview'], id: 'fixture' };
  const project = {
    name: 'crm',
    rootDirectory: 'apps/crm',
    ssoProtection: {},
    env: [entry, { ...entry, id: 'prod', target: ['production'] }],
  };
  assert.deepEqual(targets(project, 'crm'), [{ id: 'fixture', key: 'DATABASE_URL' }]);
  for (const override of [
    { target: ['production', 'preview'] },
    { type: 'plain' },
    { gitBranch: 'other' },
    { customEnvironmentIds: ['other'] },
    { target: ['production'] },
  ])
    assert.throws(() => targets({ ...project, env: [{ ...entry, ...override }] }, 'crm'));
  assert.throws(() => targets(project, 'wms'));
});

test('checkpoint follows pool verification and every Preview change', async () => {
  const env = ['DIRECT_URL', 'DATABASE_URL'].map((key) => ({
    id: key,
    key,
    type: 'sensitive',
    target: ['preview'],
  }));
  const project = { name: 'ledger', rootDirectory: 'apps/ledger', ssoProtection: {}, env };
  const item = {
    app: 'ledger',
    password: 'a'.repeat(72),
    entries: targets(project, 'ledger'),
    url: 'test',
    projectId: 'fixture',
  };
  for (const fail of ['ready', 'login', 'DATABASE_URL', 'ok']) {
    const calls = [];
    const db = {
      async query(sql) {
        if (sql.startsWith('select')) return { rowCount: 1, rows: [{ ready: fail === 'ready' }] };
        calls.push(sql.includes('password') ? 'password' : 'checkpoint');
      },
    };
    const api = async (_, body) => {
      if (!body) return project;
      assert.deepEqual(body.target, ['preview']);
      const key = new URL(body.value).port === '5432' ? 'DIRECT_URL' : 'DATABASE_URL';
      calls.push(key);
      if (fail === key) throw Error('patch');
    };
    const verify = async () => {
      calls.push('login');
      if (fail === 'login') throw Error('login');
    };
    const run = bootstrap({ db, api, verify, owner }, item);
    if (fail === 'login' || fail === 'DATABASE_URL') await assert.rejects(run);
    else await run;
    const expected = ['password', 'login', 'DIRECT_URL', 'DATABASE_URL', 'checkpoint'];
    assert.deepEqual(calls, expected.slice(0, { ready: 0, login: 2, DATABASE_URL: 4, ok: 5 }[fail]));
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
