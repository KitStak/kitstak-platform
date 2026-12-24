/**
 * The architecture records say what the repository holds. This checks the parts a script can check,
 * on every pull request (PROC-03, PROC-05, PROC-06, ACC-09). It needs no install: Node only.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const DOCS = 'docs/architecture/';
const read = (path) => readFileSync(join(root, path), 'utf8');
const doc = (name) => read(DOCS + name);

/** The text under a heading that starts with `title`, up to the next heading of the same level. */
function section(text, level, title) {
  // A line that starts with # inside a code fence is not a heading.
  let fenced = false;
  const lines = text.split('\n');
  const heading = lines.map((line) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    return !fenced && /^#+ /.test(line);
  });
  const mark = '#'.repeat(level) + ' ';
  const start = lines.findIndex(
    (line, i) =>
      heading[i] && line.startsWith(mark + title) && !/^\w/.test(line.slice((mark + title).length)),
  );
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && heading[i] && line.indexOf(' ') <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

// ACC-09: requirement, status, evidence.

const matrixRows = doc('COMPLIANCE_MATRIX.md')
  .split('\n')
  .map((line) => /^\|\s*([A-Z]+-\d+)\s*\|\s*([A-Z ]+?)\s*\|(.*)$/.exec(line))
  .filter(Boolean)
  .map(([, id, status, rest]) => ({ id, status, rest }));

test('ACC-09: every requirement in TARGET.md has exactly one row in the matrix, and no row is extra', () => {
  // RC rows are owner decisions about conflicts in the brief, not requirements.
  const wanted = [...doc('TARGET.md').matchAll(/\|\s*([A-Z]+-\d+)\s*\|/g)]
    .map((match) => match[1])
    .filter((id) => !id.startsWith('RC-'));
  assert.ok(wanted.length > 150, 'the scan of TARGET.md found the requirements');
  assert.deepEqual(matrixRows.map((row) => row.id).sort(), [...new Set(wanted)].sort());
});

test('ACC-09: every verified row names its evidence, and every V and T id in the matrix exists', () => {
  const entries = new Set([...doc('VERIFICATION.md').matchAll(/^## (V-\d+)\b/gm)].map((match) => match[1]));
  const tasks = new Set(doc('ROADMAP.md').match(/\bT-\d+\b/g));
  for (const { id, status, rest } of matrixRows) {
    const evidence = rest.match(/\bV-\d+\b/g) ?? [];
    if (status === 'VERIFIED COMPLETE')
      assert.ok(evidence.length > 0, `${id} is verified and names no entry of VERIFICATION.md`);
    for (const entry of evidence) assert.ok(entries.has(entry), `${id} names ${entry}, which does not exist`);
    for (const task of rest.match(/\bT-\d+\b/g) ?? [])
      assert.ok(tasks.has(task), `${id} names ${task}, which is not in ROADMAP.md`);
  }
});

const OPEN_ROWS = /No row is verified complete on this entry/;

test('ACC-09: a verified row is named by the evidence entry it cites', () => {
  const entries = new Map(
    doc('VERIFICATION.md')
      .split(/^(?=## V-\d+)/m)
      .filter((part) => part.startsWith('## V-'))
      .map((part) => [/^## (V-\d+)/.exec(part)[1], part]),
  );
  const names = (entry, id) => {
    if (new RegExp(`\\b${id}\\b`).test(entry)) return true;
    const [, family, number] = /^(.+)-(\d+)$/.exec(id);
    return [...entry.matchAll(new RegExp(`${family}-(\\d+) to ${family}-(\\d+)`, 'g'))].some(
      ([, from, to]) => Number(from) <= Number(number) && Number(number) <= Number(to),
    );
  };
  const unnamed = matrixRows
    .filter(({ status }) => status === 'VERIFIED COMPLETE')
    .filter(({ id, rest }) => {
      const cited = [...rest.matchAll(/\[(V-\d+)\]/g)].map(([, v]) => v);
      // An entry about open rows names them, but it verifies none.
      const proof = cited.map((v) => entries.get(v) ?? '').filter((entry) => !OPEN_ROWS.test(entry));
      return !proof.some((entry) => names(entry, id));
    })
    .map(({ id }) => id);
  assert.deepEqual(unnamed, []);
});

test('ACC-09: every file linked from the architecture records exists', () => {
  const broken = [];
  for (const name of readdirSync(join(root, DOCS)).filter((file) => file.endsWith('.md')))
    for (const [, target] of doc(name).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g))
      if (!/^[a-z]+:/i.test(target) && !existsSync(join(root, DOCS, dirname(name), target)))
        broken.push(`${name}: ${target}`);
  assert.deepEqual(broken, []);
});

// PROC-06: the sixteen deliverables of brief section 16.

const DELIVERABLES = [
  ['Current-state ecosystem architecture map', 'CURRENT_STATE.md', '1. Shape of the platform'],
  ['Target-state ecosystem architecture map', 'TARGET.md', 'Requirements'],
  ['Canonical entity registry', 'ENTITY_REGISTRY.md', '2. Registry'],
  ['Data ownership matrix', 'ENTITY_REGISTRY.md', '3. Data ownership matrix'],
  ['Application dependency graph', 'CAPABILITY_REGISTRY.md', '2. Application dependency graph'],
  ['Application manifest registry', 'CAPABILITY_REGISTRY.md', '4. Application manifest registry'],
  ['Capability registry', 'CAPABILITY_REGISTRY.md', '5. Capability registry'],
  ['Cross-application integration matrix', 'INTEGRATION_MATRIX.md', '2. Integration matrix'],
  ['Subscription lifecycle specification', 'SUBSCRIPTION_LIFECYCLE.md', '2. Lifecycle state machine'],
  ['Standalone workflow matrix', 'SUBSCRIPTION_LIFECYCLE.md', '4. Standalone workflow matrix'],
  ['Configuration test matrix', 'CONFIGURATION_MATRIX.md', '3. What each configuration must do'],
  ['Technical debt register', 'READINESS.md', '2. Technical debt register'],
  ['Dependency-ordered modernization backlog', 'ROADMAP.md', 'Phase 2'],
  ['Data migration and reconciliation strategy', 'READINESS.md', '3. Data migration'],
  ['Production-readiness assessment', 'READINESS.md', '4. Production-readiness assessment'],
  [
    'Permission registry, role templates, authorization policy matrix and role-based regression tests',
    'PERMISSION_REGISTRY.md',
    '3. Permission registry',
    '4. Role templates',
    '5. Authorization policy matrix',
    '6. Role regression test plan',
  ],
];

test('PROC-06: each of the sixteen deliverables of the brief is written', () => {
  const list = /\*\*Required deliverables\*\*\n([\s\S]*?)\n\*\*/.exec(doc('BRIEF.md'))[1];
  const asked = [...list.matchAll(/^- (.+)\.$/gm)].map((match) => match[1]);
  assert.deepEqual(
    DELIVERABLES.map(([name]) => name),
    asked,
  );
  for (const [name, file, ...titles] of DELIVERABLES)
    for (const title of titles) {
      const text = section(doc(file), 2, title);
      assert.ok(text && text.trim().length > 400, `${name}: "${title}" is missing or empty in ${file}`);
    }
});

// PROC-05: reference intelligence per domain.

test('PROC-05: every domain of the brief has references, findings with a level and an own spec', () => {
  const page = doc('REFERENCE_INTELLIGENCE.md');
  const brief = section(doc('BRIEF.md'), 2, '14. Use REA');
  const cells = (line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
  const table = (text) =>
    text
      .split('\n')
      .filter((line) => line.startsWith('|') && !/^\|[\s|:-]+$/.test(line))
      .slice(1)
      .map(cells);
  const domains = table(brief).map(([app, benchmarks]) => ({
    app: app.replace('&', 'and'),
    benchmarks: benchmarks.split(',').map((name) => name.trim()),
  }));
  assert.equal(domains.length, 7);

  const index = table(section(page, 2, 'Index'));
  assert.deepEqual(
    index.map(([app]) => app),
    domains.map(({ app }) => app),
  );
  for (const [i, { app, benchmarks }] of domains.entries()) {
    const [, references, , spec] = index[i];
    for (const name of benchmarks)
      assert.ok(references.toLowerCase().includes(name.toLowerCase()), `${app} leaves out ${name}`);
    assert.match(spec, /\]\([^)]+\.md\)/, `${app} names its own spec`);

    const findings = section(page, 3, app);
    assert.ok(findings, `${app} has findings`);
    const rows = table(findings);
    assert.ok(rows.length > 0, `${app} has findings`);
    for (const [finding, level, decision] of rows) {
      assert.match(level, /^(Observed|Documented|Reported|Inferred)$/, `${app}: ${finding}`);
      assert.ok(decision, `${app}: a finding with no KitStak decision: ${finding}`);
      if (level === 'Documented' || level === 'Reported')
        assert.match(finding, /\]\(https:\/\//, `${app}: no source for: ${finding}`);
    }
    assert.match(findings, /^Platform rule that wins: /m, `${app} says where the platform rule wins`);
  }
});

// PROC-03: a shared package says which problem it solves, and is used.

function* sources(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (/^(node_modules|\.next|dist|tests?|e2e|__tests__)$/.test(entry.name)) continue;
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(tsx?|mjs|css)$/.test(entry.name) && !/\.test\./.test(entry.name)) yield path;
  }
}

test('PROC-03: every shared package states its purpose and has two users or a reason', () => {
  const readme = read('packages/README.md');
  const packages = ['packages', 'packages/platform'].flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((name) => existsSync(join(root, dir, name, 'package.json')))
      .map((name) => ({ dir: `${dir}/${name}`, name: JSON.parse(read(`${dir}/${name}/package.json`)).name })),
  );
  const users = new Map(packages.map(({ name }) => [name, new Set()]));
  for (const area of ['apps', 'packages', 'tools'])
    for (const path of sources(area)) {
      const owner = path
        .split('/')
        .slice(0, path.startsWith('packages/platform/') ? 3 : 2)
        .join('/');
      for (const [, name] of read(path).matchAll(/['"](@kitstak\/[a-z-]+)[/'"]/g))
        if (packages.some((item) => item.name === name && item.dir !== owner)) users.get(name).add(owner);
    }
  const purpose = new Map(
    [...readme.matchAll(/^\| `(@kitstak\/[a-z-]+)`\s*\|\s*(.+?)\s*\|$/gm)].map((match) => [
      match[1],
      match[2],
    ]),
  );
  const reasons = section(readme, 3, 'Packages with fewer than two users');
  assert.ok(reasons, 'packages/README.md lists the packages with fewer than two users');
  const excused = new Set([...reasons.matchAll(/^- `(@kitstak\/[a-z-]+)`: \S/gm)].map((match) => match[1]));

  assert.deepEqual([...purpose.keys()].sort(), packages.map(({ name }) => name).sort());
  for (const { name } of packages) {
    assert.ok(purpose.get(name).length > 20, `${name} says what it is for`);
    if (!excused.has(name))
      assert.ok(users.get(name).size >= 2, `${name} has ${users.get(name).size} users and no stated reason`);
  }
  // A package that gained its second user no longer needs a reason.
  for (const name of excused)
    assert.ok(users.get(name)?.size < 2, `${name} can come off the list of reasons`);
});
