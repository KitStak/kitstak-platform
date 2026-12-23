/**
 * F-147: no Playwright config, browser test or browser script reaches a host that is not this machine.
 * The scan reads every tracked source file, so a new config or script without the guard fails here.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isLocalUrl, LOCAL_ONLY_PROXY, localUrl } from './playwright/local-hosts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REMOTE = 'https://remote.invalid';

const files = execFileSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '*.ts',
    '*.tsx',
    '*.mts',
    '*.mjs',
    '*.cjs',
    '*.js',
  ],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
)
  .split('\n')
  .filter((file) => file && file !== 'packages/config/local-hosts.test.mjs')
  .flatMap((file) => {
    try {
      return [{ file, text: readFileSync(path.join(ROOT, file), 'utf8') }];
    } catch {
      return []; // deleted in the working tree
    }
  })
  .filter(({ text }) => /playwright/i.test(text));

/** The text between the brackets of every call that `pattern` ends on, comment lines left out. */
function calls(source, pattern) {
  const text = source.replace(/^\s*(?:\/?\*|\/\/).*$/gm, '');
  return [...text.matchAll(pattern)].map((match) => {
    let depth = 1;
    let end = match.index + match[0].length;
    const start = end;
    for (; depth > 0 && end < text.length; end += 1) {
      if (text[end] === '(') depth += 1;
      if (text[end] === ')') depth -= 1;
    }
    return text.slice(start, end - 1);
  });
}

test('only an http address on this machine is local', () => {
  for (const url of [
    'http://localhost:3000',
    'http://127.0.0.1:3300/login',
    'https://localhost',
    'http://[::1]:3000',
    'http://LOCALHOST:3000',
  ])
    assert.equal(isLocalUrl(url), true, url);
  for (const url of [
    REMOTE,
    'http://localhost.remote.invalid',
    'http://localhost@remote.invalid',
    'http://localhost:3000@remote.invalid',
    'http://remote.invalid/?next=http://localhost:3000',
    'http://10.0.0.5:3000',
    'http://0.0.0.0:3000',
    'file:///etc/hosts',
    'localhost:3000',
    '',
    undefined,
  ])
    assert.equal(isLocalUrl(url), false, String(url));
});

test('localUrl returns a local address unchanged and names the setting of a remote one', () => {
  assert.equal(localUrl('http://localhost:3000/', 'E2E_BASE_URL'), 'http://localhost:3000/');
  assert.throws(() => localUrl(REMOTE, 'E2E_BASE_URL'), /only run against localhost.*E2E_BASE_URL/);
});

test('the proxy is a closed port on this machine and only this machine skips it', () => {
  assert.equal(LOCAL_ONLY_PROXY.server, 'http://127.0.0.1:9');
  assert.deepEqual(LOCAL_ONLY_PROXY.bypass.split(','), ['localhost', '127.0.0.1', '[::1]']);
});

test('every Playwright config sends the browser through the proxy', () => {
  const configs = files.filter(({ text }) => /\bdefineConfig\(/.test(text) && /@playwright\/test/.test(text));
  assert.deepEqual(configs.map(({ file }) => file).sort(), [
    'apps/crew/playwright.config.ts',
    'apps/crm/e2e/admin.slow.config.ts',
    'apps/crm/playwright.config.ts',
    'apps/ledger/playwright.config.ts',
    'apps/portal/playwright.config.ts',
    'apps/projects/playwright.config.ts',
    'apps/pulse/playwright.config.ts',
    'apps/wms/playwright.config.ts',
  ]);
  for (const { file, text } of configs) {
    if (file === 'apps/crm/e2e/admin.slow.config.ts') {
      // It keeps the settings of the CRM config, the proxy included.
      assert.match(text, /\.\.\.base\b/, file);
      assert.match(text, /\buse: \{ \.\.\.base\.use,/, file);
      assert.doesNotMatch(text, /\bproxy:/, file);
      continue;
    }
    assert.match(text, /\n {2}use: \{[^}]*\n {4}proxy: LOCAL_ONLY_PROXY,/, file);
    assert.equal(text.match(/\bproxy:/g).length, 1, `${file}: a project must not replace the proxy`);
  }
});

test('every browser launch and every request context made by hand passes the proxy', () => {
  const launches =
    /\b(?:chromium|firefox|webkit|browserType)\s*\.\s*(?:launch|launchPersistentContext|launchServer)\(/g;
  const requests = /\b(?:\w*[rR]equest)\s*\.\s*newContext\(/g;
  let found = 0;
  for (const { file, text } of files)
    for (const args of [...calls(text, launches), ...calls(text, requests)]) {
      found += 1;
      assert.match(args, /\bproxy: LOCAL_ONLY_PROXY\b/, `${file}: ${args.slice(0, 80)}`);
    }
  assert.ok(found >= 25, `the scan only found ${found} calls`);
  for (const { file, text } of files) {
    assert.doesNotMatch(text, /\bconnectOverCDP\(|\bchromium\.connect\(/, file);
    // A test or a context with its own proxy setting would replace the guard.
    for (const [setting] of text.matchAll(/\bproxy: [^,}\n]+/g))
      if (/newContext|test\.use|launch|defineConfig/.test(text))
        assert.equal(setting.trim(), 'proxy: LOCAL_ONLY_PROXY', file);
  }
});

test('every address a browser test or script reads from the environment goes through localUrl', () => {
  const setting =
    /process\.env\.(?:(?:E2E|SHOT|PULSE|PROJECTS|CRM)_(?:[A-Z]+_)*(?:URL|ORIGIN))\b(?<!DATABASE_URL)/g;
  for (const { file, text } of files) {
    if (!/newContext\(|\.launch\(|defineConfig\(|\be2e\//.test(text) && !/\/e2e\//.test(file)) continue;
    for (const match of text.matchAll(setting)) {
      const before = text.slice(Math.max(0, match.index - 160), match.index);
      const after = text.slice(match.index, match.index + 120);
      const guarded =
        /localUrl\([^;]*$/.test(before) ||
        /^\S+\s*\?\s*localUrl\(/.test(after) || // the setting is optional
        /base: $/.test(before) || // shot scripts: checked once --base is read
        /const raw = $/.test(before); // apps/crm/e2e/support/paths.ts checks what it returns
      assert.ok(guarded, `${file}: ${match[0]}`);
    }
    if (/\bbase: process\.env\./.test(text)) assert.match(text, /localUrl\(options\.base, '--base'\)/, file);
    if (/const raw = process\.env\.E2E_BASE_URL/.test(text)) assert.match(text, /return localUrl\(/, file);
  }
});

const list = (app, env) =>
  new Promise((resolve) => {
    execFile(
      'pnpm',
      ['exec', 'playwright', 'test', '--list'],
      {
        cwd: path.join(ROOT, 'apps', app),
        env: {
          ...process.env,
          // The Crew and Ledger configs want a local database address. Listing never connects to it.
          DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:1/list_only',
          E2E_CHROMIUM: process.execPath,
          PLAYWRIGHT_CHROMIUM_EXECUTABLE: process.execPath,
          ...env,
        },
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => resolve({ code: error ? 1 : 0, output: stdout + stderr }),
    );
  });

// `--list` loads the config and every spec, and starts no browser, server or global setup.
test(
  'the config of every app loads for localhost and refuses a remote address',
  { timeout: 300_000 },
  async () => {
    const apps = ['crew', 'crm', 'ledger', 'portal', 'projects', 'pulse', 'wms'];
    await Promise.all(
      apps.map(async (app) => {
        const local = await list(app, { E2E_BASE_URL: 'http://localhost:3999' });
        assert.equal(local.code, 0, `${app}: ${local.output.slice(-2000)}`);
        assert.match(local.output, /Total: [1-9]\d* tests? in/, app);
        const remote = await list(app, { E2E_BASE_URL: REMOTE });
        assert.equal(remote.code, 1, app);
        assert.match(remote.output, /Browser tests only run against localhost \(F-147\)/, app);
      }),
    );
  },
);
