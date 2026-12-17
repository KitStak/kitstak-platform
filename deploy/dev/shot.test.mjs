import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { demoPassword } from './demo-password.mjs';
import { routes } from './shot-routes.mjs';

const cli = fileURLToPath(new URL('./shot.mjs', import.meta.url));
const run = (out, ...args) =>
  promisify(execFile)(
    process.execPath,
    [cli, '--manifest', '--size', 'desktop', '--theme', 'light', '--wait', '0', '--out', out, ...args],
    {
      env: { ...process.env, SHOT_USER: 'owner@fixture.example', SHOT_PASSWORD: 'fixture-only' },
    },
  );

test('the paired HTTP harness can still read the Northwind defaults', async () => {
  const source = await readFile(cli, 'utf8');
  const defaults = source.match(/user: '([^']+)',\s*password: '([^']+)',/);
  assert.ok(defaults?.[1] === 'maya@northwind-robotics.example' && defaults[2] === demoPassword('crm'));
});

test('all seven applications have authenticated landing manifests', () => {
  assert.deepEqual(Object.keys(routes).sort(), [
    'crew',
    'crm',
    'ledger',
    'portal',
    'projects',
    'pulse',
    'wms',
  ]);
  for (const entries of Object.values(routes)) {
    assert.ok(entries.length > 0);
    for (const { path, ready } of entries) {
      assert.match(path, /^\/(?!\/)/);
      assert.ok(ready);
    }
  }
});

test('manifests reject mixed manual captures and remote origins before sign-in', async () => {
  await assert.rejects(run(tmpdir(), '--app', 'crew', '--anon'), /requires sign-in/);
  await assert.rejects(run(tmpdir(), '--app', 'ledger', '/'), /requires sign-in/);
  await assert.rejects(run(tmpdir(), '--base', 'https://example.com'), /local app origin/);
});

test('the CLI waits for each expected page and refuses to capture a redirected login', async (t) => {
  const out = await mkdtemp(path.join(tmpdir(), 'shot-test-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  let badResponse = false;
  let standalone = false;
  const server = createServer((req, res) => {
    if (req.url === '/api/auth/sign-in/email' && req.method === 'POST') {
      res.setHeader('Set-Cookie', 'test=signed-in; Path=/; HttpOnly');
      res.end('{}');
      return;
    }
    if (req.url === '/api/auth/organization/set-active') {
      if (badResponse) {
        res.end('private-fixture-value');
        return;
      }
      res.end(JSON.stringify({ id: 'org1', slug: 'northwind-robotics' }));
      return;
    }
    if (req.url === '/api/auth/get-session') {
      res.end(
        JSON.stringify({
          user: { email: 'owner@fixture.example' },
          session: { activeOrganizationId: 'org1' },
        }),
      );
      return;
    }
    if (req.url === '/dashboard') {
      res.writeHead(302, { location: '/login' });
      res.end();
      return;
    }
    if (!req.headers.cookie?.includes('test=signed-in')) res.statusCode = 403;
    res.setHeader('Content-Type', 'text/html');
    const marker = standalone ? 'launcher-no-apps' : req.url === '/' ? 'home-open-today' : 'time-week-label';
    res.end(`<p data-testid="${marker}">Fixture</p>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  await assert.rejects(
    run(out, '--app', 'crew', '--base', base, '--org', 'wrong'),
    /Unexpected screenshot user or workspace/,
  );
  await run(out, '--app', 'crew', '--base', base);
  await assert.rejects(
    run(out, '--app', 'wms', '--base', base, '--org', 'northwind-robotics'),
    /Unexpected response or redirect/,
  );
  standalone = true;
  await run(out, '--app', 'portal', '--standalone', '--base', base);
  badResponse = true;
  await assert.rejects(run(out, '--app', 'crew', '--base', base), (err) => {
    assert.match(err.stderr, /Capture failed/);
    assert.doesNotMatch(err.stderr, /private-fixture-value|signed-in|fixture-only/);
    return true;
  });
  assert.deepEqual((await readdir(out)).sort(), [
    'crew-home-desktop-light.png',
    'crew-time-desktop-light.png',
    'portal-standalone-home-desktop-light.png',
  ]);
});
