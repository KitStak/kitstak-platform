// Structural rules of the platform, read from the source tree (docs/architecture/TARGET.md).
// Each test names the requirement it proves. They run uncached in the CI `packages` job, so a
// change anywhere in the repository is checked. Every rule also runs against a made-up breach,
// so a scan that silently stops matching fails here.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const PRODUCT_APPS = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];
const ALL_APPS = [...PRODUCT_APPS, 'web'];
/** The Postgres schema each app owns. Portal and the marketing site own none. */
const APP_SCHEMA = { crm: 'crm', wms: 'wms', projects: 'pm', pulse: 'pulse', crew: 'crew', ledger: 'ledger' };

const SKIP_DIRS = new Set(['node_modules', '.next', '.turbo', 'dist', 'coverage', '.data', 'test-results']);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:test|tests|__tests__|e2e)\//;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}
const rel = (path) => relative(root, path).split('\\').join('/');
const read = (path) => readFileSync(path, 'utf8');
/** Runtime TypeScript under a directory: no tests, no declaration files. */
function runtimeSource(dir) {
  return walk(join(root, dir))
    .filter((path) => /\.[cm]?tsx?$/.test(path) && !path.endsWith('.d.ts') && !TEST_FILE.test(rel(path)))
    .map((path) => ({ file: rel(path), source: read(path) }));
}
const appSource = Object.fromEntries(ALL_APPS.map((app) => [app, runtimeSource(`apps/${app}/src`)]));
const packageDirs = [
  ...readdirSync(join(root, 'packages')).map((name) => `packages/${name}`),
  ...(existsSync(join(root, 'packages/platform'))
    ? readdirSync(join(root, 'packages/platform')).map((name) => `packages/platform/${name}`)
    : []),
].filter((dir) => existsSync(join(root, dir, 'package.json')));

// ---------------------------------------------------------------------------------------------
// MAINT-02: no circular dependencies between workspaces.

function manifests() {
  const dirs = [
    ...ALL_APPS.map((app) => `apps/${app}`),
    ...packageDirs,
    ...readdirSync(join(root, 'tools')).map((name) => `tools/${name}`),
  ].filter((dir) => existsSync(join(root, dir, 'package.json')));
  return dirs.map((dir) => ({ dir, manifest: JSON.parse(read(join(root, dir, 'package.json'))) }));
}
/** The first dependency cycle in a graph of name to names, or null. */
function findCycle(graph) {
  const done = new Set();
  const stack = [];
  function visit(name) {
    if (done.has(name)) return null;
    const at = stack.indexOf(name);
    if (at !== -1) return [...stack.slice(at), name];
    stack.push(name);
    for (const next of graph.get(name) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    stack.pop();
    done.add(name);
    return null;
  }
  for (const name of graph.keys()) {
    const cycle = visit(name);
    if (cycle) return cycle;
  }
  return null;
}

test('MAINT-02: workspace dependencies have no cycle', () => {
  const all = manifests();
  const names = new Set(all.map(({ manifest }) => manifest.name));
  assert.ok(names.size > 20, 'the workspace list is read');
  const graph = new Map(
    all.map(({ manifest }) => [
      manifest.name,
      ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
        .flatMap((key) => Object.keys(manifest[key] ?? {}))
        .filter((name) => names.has(name)),
    ]),
  );
  assert.equal(findCycle(graph), null);
  // The detector sees a cycle when there is one.
  assert.deepEqual(
    findCycle(
      new Map([
        ['a', ['b']],
        ['b', ['c']],
        ['c', ['a']],
      ]),
    ),
    ['a', 'b', 'c', 'a'],
  );
});

test('MAINT-02: every @kitstak import is a declared dependency, so the manifest graph is the real one', () => {
  const all = manifests();
  const names = new Set(all.map(({ manifest }) => manifest.name));
  const missing = [];
  for (const { dir, manifest } of all) {
    const declared = new Set(
      ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((key) =>
        Object.keys(manifest[key] ?? {}),
      ),
    );
    // Source only. The lint scripts beside this file quote import lines as fixtures.
    for (const path of walk(join(root, dir, 'src'))) {
      if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
      for (const match of read(path).matchAll(/\bfrom\s+['"](@kitstak\/[a-z0-9-]+)/g)) {
        const name = match[1];
        if (names.has(name) && name !== manifest.name && !declared.has(name)) {
          missing.push(`${rel(path)} imports ${name}, which ${manifest.name} does not declare`);
        }
      }
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

// ---------------------------------------------------------------------------------------------
// CORE-01: one identity. Every app signs people in through the shared Better Auth setup and
// reads the one session cookie.

/**
 * The two ways an app may build its one auth instance: the shared factory, or the product apps'
 * wrapper over it (`createAppAuth`, which adds the billing rules and is itself one `createAuth`).
 */
const AUTH_BUILDERS = [
  { name: 'createAuth', from: '@kitstak/auth' },
  { name: 'createAppAuth', from: '@kitstak/billing/app-auth' },
];

function identityBreaches(app, files) {
  const errors = [];
  const calls = files.flatMap(({ file, source }) =>
    AUTH_BUILDERS.flatMap((builder) =>
      [...source.matchAll(new RegExp(`\\b${builder.name}\\(`, 'g'))].map(() => ({ file, source, builder })),
    ),
  );
  if (calls.length !== 1) errors.push(`${app} builds its auth instance ${calls.length} times, expected once`);
  for (const { file, source, builder } of calls) {
    const imported = new RegExp(
      `import\\s*\\{[^}]*\\b${builder.name}\\b[^}]*\\}\\s*from\\s*['"]${builder.from}['"]`,
    );
    if (!imported.test(source)) errors.push(`${file} does not take ${builder.name} from ${builder.from}`);
  }
  for (const { file, source } of files) {
    if (/\bbetterAuth\(/.test(source)) errors.push(`${file} builds its own Better Auth instance`);
    if (/from\s+['"]better-auth['"]/.test(source) && /\bbetterAuth\b/.test(source)) {
      errors.push(`${file} imports betterAuth directly`);
    }
    for (const match of source.matchAll(/cookiePrefix\s*:\s*([^,}\s)]+)/g)) {
      if (match[1] !== 'SESSION_COOKIE_PREFIX') errors.push(`${file} sets its own cookie prefix`);
    }
  }
  return errors;
}

test('CORE-01: every app uses the one shared sign-in and the one session cookie', () => {
  for (const app of PRODUCT_APPS) assert.deepEqual(identityBreaches(app, appSource[app]), []);
  // The marketing site has no sign-in of its own.
  assert.deepEqual(
    appSource.web
      .filter(({ source }) => /\b(?:createAuth|betterAuth)\(/.test(source))
      .map(({ file }) => file),
    [],
  );
  // The shared setup is the only place that builds Better Auth, sets the cookie prefix and names
  // the user table, and that table is in core.
  const builders = packageDirs
    .flatMap((dir) => runtimeSource(`${dir}/src`))
    .filter(({ source }) => /\bbetterAuth\(\{/.test(source))
    .map(({ file }) => file);
  assert.deepEqual(builders, ['packages/auth/src/create-auth.ts']);
  // The product apps' wrapper is one call of the shared factory, taken from @kitstak/auth.
  const wrapper = read(join(root, 'packages/billing/src/app-auth.ts'));
  assert.equal([...wrapper.matchAll(/\bcreateAuth\(/g)].length, 1);
  assert.match(wrapper, /import\s*\{[^}]*\bcreateAuth\b[^}]*\}\s*from\s*['"]@kitstak\/auth['"]/);
  assert.match(read(join(root, 'packages/auth/src/options.ts')), /cookiePrefix:\s*SESSION_COOKIE_PREFIX/);
  const authSchema = read(join(root, 'packages/db/src/schema/core/auth.ts'));
  assert.match(authSchema, /pgSchema\('core'\)/);
  assert.match(authSchema, /core\.table\(\s*'user'/);

  // Made-up breaches are caught.
  const own = [{ file: 'x.ts', source: "import { betterAuth } from 'better-auth';\nbetterAuth({})" }];
  assert.ok(identityBreaches('x', own).length >= 2);
  const prefix = [
    {
      file: 'y.ts',
      source: "import { createAuth } from '@kitstak/auth';\ncreateAuth({ cookiePrefix: 'mine' })",
    },
  ];
  assert.deepEqual(identityBreaches('y', prefix), ['y.ts sets its own cookie prefix']);
  const wrapped = [
    {
      file: 'z.ts',
      source: "import { createAppAuth } from '@kitstak/billing/app-auth';\ncreateAppAuth({})",
    },
  ];
  assert.deepEqual(identityBreaches('z', wrapped), []);
  const elsewhere = [{ file: 'w.ts', source: "import { createAppAuth } from './mine';\ncreateAppAuth({})" }];
  assert.deepEqual(identityBreaches('w', elsewhere), [
    'w.ts does not take createAppAuth from @kitstak/billing/app-auth',
  ]);
  const twice = [
    ...wrapped,
    { file: 'v.ts', source: "import { createAuth } from '@kitstak/auth';\ncreateAuth({})" },
  ];
  assert.deepEqual(identityBreaches('v', twice), ['v builds its auth instance 2 times, expected once']);
  assert.deepEqual(identityBreaches('u', []), ['u builds its auth instance 0 times, expected once']);
});

// ---------------------------------------------------------------------------------------------
// DYN-07: one codebase. No app branches on a named customer, organization or plan build.

/**
 * The platform's own workspace slug is the only organization named in code: the WMS keeps the
 * first warehouse in the base schema under it. Nothing else may name an organization.
 */
const ORG_CONSTANTS = {
  'apps/wms/src/server/tenancy/registry.ts': ["PLATFORM_ORG_SLUG = 'kitstak'"],
  'apps/wms/src/server/auth/credentials.ts': ["PLATFORM_ORG_SLUG = 'kitstak'"],
};
const ORG_CONSTANT =
  /\b([A-Z][A-Z0-9_]*(?:ORG|ORGANIZATION|TENANT|WORKSPACE|CUSTOMER)[A-Z0-9_]*_(?:SLUG|ID|SLUGS|IDS))\s*(?::[^=\n]+)?=\s*(['"`])([^'"`\n]+)\2/g;
const ORG_SUBJECT =
  /(?<!typeof\s+(?:\w+\??\.)*)\b(?:org(?:anization)?(?:Id|Slug|_id|_slug)?|tenant(?:Id|Slug)?|workspace(?:Id|Slug)?|activeOrganizationId)(?:\?)?(?:\.(?:id|slug|name))?\s*(?:===|!==|==|!=)\s*(['"`])([^'"`\n]+)\1/g;
const ORG_SUBJECT_REVERSED =
  /(['"`])([^'"`\n]+)\1\s*(?:===|!==|==|!=)\s*(?:\w+\.)*(?:org(?:anization)?(?:Id|Slug)|tenant(?:Id|Slug)|workspace(?:Id|Slug)|activeOrganizationId)\b/g;
const UUID = /['"`]([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})['"`]/gi;
const DEV_FILE =
  /\/(?:seed|seeds|fixtures|dev|demo|scripts|mocks?)\/|(?:seed|fixture|demo|mock)[^/]*\.[cm]?tsx?$/;

function namedOrgBreaches(file, source) {
  const errors = [];
  for (const pattern of [ORG_SUBJECT, ORG_SUBJECT_REVERSED]) {
    for (const match of source.matchAll(pattern))
      errors.push(`${file} compares an organization with '${match[2]}'`);
  }
  for (const match of source.matchAll(ORG_CONSTANT)) {
    const found = `${match[1]} = '${match[3]}'`;
    if (!(ORG_CONSTANTS[file] ?? []).includes(found)) errors.push(`${file} names an organization: ${found}`);
  }
  for (const match of source.matchAll(UUID)) errors.push(`${file} names the record ${match[1]}`);
  return errors;
}

test('DYN-07: no app source branches on a named organization or customer', () => {
  const errors = [];
  const used = new Set();
  for (const app of ALL_APPS) {
    for (const { file, source } of appSource[app]) {
      if (DEV_FILE.test(file)) continue;
      if (ORG_CONSTANTS[file] && [...source.matchAll(ORG_CONSTANT)].length > 0) used.add(file);
      errors.push(...namedOrgBreaches(file, source));
    }
  }
  assert.deepEqual(errors, []);
  // An exception that no longer applies is removed, not kept.
  assert.deepEqual(
    Object.keys(ORG_CONSTANTS).filter((file) => !used.has(file)),
    [],
  );
  // There is one build per app: no app or package directory is a copy for a customer or a plan.
  const dirs = [...readdirSync(join(root, 'apps')), ...readdirSync(join(root, 'packages'))];
  assert.deepEqual(
    dirs.filter((name) => /(?:^|-)(?:enterprise|pro|starter|lite|custom|client|customer)(?:-|$)/.test(name)),
    [],
  );

  assert.equal(namedOrgBreaches('a.ts', "if (org.slug === 'acme') return special();").length, 1);
  assert.equal(namedOrgBreaches('a.ts', "if ('acme' === session.orgSlug) x();").length, 1);
  assert.equal(namedOrgBreaches('a.ts', "const VIP = '3f2c1a90-1b2c-4d3e-8f4a-5b6c7d8e9f01';").length, 1);
  assert.equal(namedOrgBreaches('a.ts', "const VIP_ORG_SLUG = 'acme';").length, 1);
  assert.equal(namedOrgBreaches('a.ts', "if (typeof row.orgId === 'string') x();").length, 0);
  assert.equal(namedOrgBreaches('a.ts', "if (org.slug === other.slug || kind === 'general') x();").length, 0);
});

// ---------------------------------------------------------------------------------------------
// DB-11: one database, one schema per domain.

test('DB-11: each app declares only its own schema and no app opens a second database', () => {
  for (const app of ALL_APPS) {
    const declared = appSource[app].flatMap(({ source }) =>
      [...source.matchAll(/\bpgSchema\(\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
    );
    assert.deepEqual(declared, APP_SCHEMA[app] ? [APP_SCHEMA[app]] : [], `${app} schemas`);
  }
  const shared = runtimeSource('packages')
    .flatMap(({ source }) =>
      [...source.matchAll(/\bpgSchema\(\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
    )
    .filter((name) => !['core', ...Object.values(APP_SCHEMA)].includes(name));
  assert.deepEqual(shared, [], 'packages declare only core and the app schemas');

  // Every connection string an app reads is the one platform database (or its direct, unpooled
  // address). A second database would need another name.
  const urls = new Set();
  for (const app of ALL_APPS) {
    for (const { source } of appSource[app]) {
      for (const match of source.matchAll(
        /\b([A-Z][A-Z0-9_]*(?:DATABASE|POSTGRES|PG)[A-Z0-9_]*_UR[LI])\b/g,
      )) {
        urls.add(match[1]);
      }
    }
  }
  // The owner addresses are a second login to the same database for migrations and owner work,
  // beside the restricted service login in DATABASE_URL (docs/architecture/TENANT_ISOLATION.md).
  const known =
    /^(?:DATABASE_URL|DIRECT_URL|TEST_DATABASE_URL|(?:CRM|WMS|PROJECTS|PULSE|CREW|LEDGER|PORTAL)_OWNER_DATABASE_URL)$/;
  assert.deepEqual(
    [...urls].filter((name) => !known.test(name)),
    [],
  );
  // The migration order in CI puts every stream into the same DATABASE_URL.
  const setup = read(join(root, 'deploy/ci/db-setup.sh'));
  for (const stream of ['kitstak-crm', 'kitstak-wms', '@kitstak/db', 'kitstak-projects', 'kitstak-pulse']) {
    assert.match(setup, new RegExp(`--filter ${stream.replace('/', '\\/')} db:migrate`));
  }
  assert.doesNotMatch(setup, /DATABASE_URL=\S+ pnpm/);
});

// ---------------------------------------------------------------------------------------------
// DOM-01 and DOM-06: the WMS owns warehouse execution records and the Ledger owns financial
// records. Nothing else defines those tables or writes to those schemas.

const OWNED_TABLES = {
  wms: {
    dir: 'apps/wms/src/server/db/schema',
    tables: ['work_orders', 'inventory', 'receipts', 'shipments', 'order_lines', 'inventory_transactions'],
  },
  ledger: {
    dir: 'apps/ledger/src/server/db/schema',
    tables: ['invoices', 'payments', 'journal_entries', 'journal_lines', 'accounts', 'estimates'],
  },
};
/** Table names another app may not define, because they would rebuild the owner's records. */
const FORBIDDEN_ELSEWHERE = {
  wms: ['inventory', 'inventory_transactions', 'receipts', 'shipments'],
  ledger: ['invoices', 'payments', 'journal_entries', 'journal_lines'],
};
/**
 * The only runtime write outside the Ledger: its own bridge records the events it receives, in
 * that one table. A bridge that wrote an invoice or a payment would fail here.
 */
const OUTSIDE_WRITERS = { ledger: [{ prefix: 'packages/ledger-bridge/src/', tables: ['bridge_events'] }] };

function tablesIn(dir) {
  return runtimeSource(dir).flatMap(({ file, source }) =>
    [...source.matchAll(/\.table\(\s*['"]([a-z0-9_]+)['"]/g)].map((match) => ({ file, table: match[1] })),
  );
}
function foreignWrites(file, source) {
  const errors = [];
  const dml =
    /\b(insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?"?(wms|ledger)"?\s*\.\s*"?([a-z_]+)/gi;
  for (const match of source.matchAll(dml)) {
    const schema = match[2].toLowerCase();
    const owner = file.startsWith(`apps/${schema}/`);
    const table = match[3].toLowerCase();
    const bridge = (OUTSIDE_WRITERS[schema] ?? []).some(
      (allowed) => file.startsWith(allowed.prefix) && allowed.tables.includes(table),
    );
    if (!owner && !bridge) errors.push(`${file} writes ${schema}.${match[3]}`);
  }
  return errors;
}

test('DOM-01, DOM-06: WMS and Ledger records are defined once and written only by their owner', () => {
  for (const [owner, { dir, tables }] of Object.entries(OWNED_TABLES)) {
    const defined = new Set(tablesIn(dir).map(({ table }) => table));
    assert.deepEqual(
      tables.filter((table) => !defined.has(table)),
      [],
      `${owner} defines its records`,
    );
  }
  const errors = [];
  for (const app of Object.keys(APP_SCHEMA)) {
    for (const { file, table } of tablesIn(`apps/${app}/src/server/db/schema`)) {
      for (const [owner, tables] of Object.entries(FORBIDDEN_ELSEWHERE)) {
        if (app !== owner && tables.includes(table))
          errors.push(`${file} defines ${table}, which ${owner} owns`);
      }
    }
  }
  for (const { file, table } of tablesIn('packages')) {
    for (const [owner, tables] of Object.entries(FORBIDDEN_ELSEWHERE)) {
      if (tables.includes(table) && !file.startsWith('packages/db/src/schema/wms')) {
        errors.push(`${file} defines ${table}, which ${owner} owns`);
      }
    }
  }
  const runtime = [
    ...ALL_APPS.flatMap((app) => appSource[app]),
    ...packageDirs.flatMap((dir) => runtimeSource(`${dir}/src`)),
  ];
  for (const { file, source } of runtime) errors.push(...foreignWrites(file, source));
  // Migrations too: no stream changes rows in the other owner's schema.
  for (const app of Object.keys(APP_SCHEMA)) {
    for (const path of walk(join(root, 'apps', app, 'drizzle')).filter((name) => name.endsWith('.sql'))) {
      errors.push(...foreignWrites(rel(path), read(path)));
    }
  }
  assert.deepEqual(errors, []);

  assert.deepEqual(foreignWrites('apps/crm/src/x.ts', 'sql`insert into ledger.invoices (id) values (1)`'), [
    'apps/crm/src/x.ts writes ledger.invoices',
  ]);
  assert.deepEqual(foreignWrites('apps/pulse/src/x.ts', 'sql`UPDATE "wms"."inventory" set qty = 0`'), [
    'apps/pulse/src/x.ts writes wms.inventory',
  ]);
  assert.deepEqual(foreignWrites('apps/ledger/src/x.ts', 'sql`delete from ledger.payments`'), []);
  assert.deepEqual(
    foreignWrites('packages/ledger-bridge/src/events.ts', 'sql`insert into ledger.bridge_events`'),
    [],
  );
});

// ---------------------------------------------------------------------------------------------
// EVT-07: a bridge never opens its own connection, so its writes join the caller's transaction.

test('EVT-07: bridges take the caller database handle and open no connection of their own', () => {
  const bridges = packageDirs.filter((dir) => dir.endsWith('-bridge'));
  assert.ok(bridges.length >= 4);
  const errors = [];
  for (const dir of bridges) {
    for (const { file, source } of runtimeSource(`${dir}/src`)) {
      if (/\bnew\s+Pool\(|\bdrizzle\(|\bpostgres\(|DATABASE_URL|DIRECT_URL/.test(source)) {
        errors.push(`${file} opens or names a database connection`);
      }
      if (/from\s+['"](?:pg|postgres)['"]/.test(source) && !/import\s+type/.test(source)) {
        errors.push(`${file} imports a database driver`);
      }
    }
  }
  assert.deepEqual(errors, []);
});

// ---------------------------------------------------------------------------------------------
// UX-07: one KitStak identity. Every app takes its tokens, logo and app marks from @kitstak/ui.

test('UX-07: every app uses the shared tokens, and the product apps the shared marks and switcher', () => {
  for (const app of ALL_APPS) {
    const dir = join(root, 'apps', app, 'src');
    const files = walk(dir);
    const styles = files.filter((path) => /\.(?:css|tsx?)$/.test(path) && !TEST_FILE.test(rel(path)));
    assert.ok(
      styles.some((path) => read(path).includes('@kitstak/ui/styles/tokens.css')),
      `${app} imports the shared tokens`,
    );
    assert.deepEqual(
      files.filter((path) => /(?:^|\/)tokens\.css$/.test(path)).map(rel),
      [],
      `${app} keeps no token file of its own`,
    );
  }
  for (const app of PRODUCT_APPS) {
    const source = appSource[app].map((entry) => entry.source).join('\n');
    assert.match(source, /from\s+['"]@kitstak\/ui(?:\/[a-z-]+)*['"]/, `${app} imports @kitstak/ui`);
    // Portal is the launcher itself and draws every app with the shared icon. The others carry the
    // shared switcher.
    const mark = app === 'portal' ? /\bAppIcon\b/ : /\bAppSwitcher\b/;
    assert.match(source, mark, `${app} shows the shared app marks`);
  }
});

// ---------------------------------------------------------------------------------------------
// CORE-14, MAINT-03: a file answer is built in one place, so its name, caching and sniffing rules hold everywhere.

/** Answers that need more than a name and a type: stored files in a sandbox, and images shown in a page. */
const OWN_FILE_ANSWERS = [
  'apps/wms/src/app/api/products/demo-image/[key]/route.ts',
  'apps/wms/src/app/api/products/image/route.ts',
  'apps/wms/src/server/repositories/platform-files.ts',
];
const setsDisposition = (source) => /['"`]content-disposition['"`]\s*(?::|,\s*(?!['"`]?\s*\)))/i.test(source);

test('CORE-14, MAINT-03: apps send files through @kitstak/auth/route-responses', () => {
  const own = Object.values(appSource)
    .flat()
    .filter(({ source }) => setsDisposition(source))
    .map(({ file }) => file)
    .sort();
  assert.deepEqual(own, OWN_FILE_ANSWERS);
  assert.ok(setsDisposition(`headers: { 'Content-Disposition': 'attachment' }`));
  assert.ok(setsDisposition(`headers.set("content-disposition", value)`));
  assert.ok(!setsDisposition(`response.headers.get('content-disposition') ?? ''`));
});

// ---------------------------------------------------------------------------------------------
// UX-02: a building block that @kitstak/ui has is bound, never copied. The Portal and the WMS have a look of their own.

test('UX-02: the CRM, Projects, Pulse, Crew and Ledger keep no copy of a shared UI part', () => {
  const shared = new Set(
    readdirSync(join(root, 'packages/ui/src/primitives')).filter((name) => !TEST_FILE.test(name)),
  );
  const copies = [];
  for (const app of ['crm', 'projects', 'pulse', 'crew', 'ledger']) {
    const dir = `apps/${app}/src/components/ui`;
    const bound = readdirSync(join(root, dir)).filter((name) => shared.has(name));
    assert.ok(bound.includes('input.tsx'), `${app} has its bindings in ${dir}`);
    for (const name of bound) {
      const part = name.replace(/\.tsx?$/, '');
      if (!read(join(root, dir, name)).includes(`from '@kitstak/ui/primitives/${part}'`)) {
        copies.push(`${dir}/${name}`);
      }
    }
  }
  assert.deepEqual(copies, []);
});
