// node --test deploy/env-targets.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  NO_PREVIEW_DATABASE_URL,
  SECRET_KEYS,
  parseEnvLs,
  plannedKeys,
  checkPreviewListing,
  removalsFor,
  STAND_IN,
  PRODUCTION,
  PUBLIC,
  SECRET,
  STAND_IN_KEYS,
  makeStandIns,
  planTargets,
  previewLeaks,
  previewNotice,
  pushOrder,
  standInsUsed,
} from './env-targets.mjs';

const PROD_DB = 'postgres://postgres.prodrefuvrcwgyzbt:prod-password-0123@pooler.example.com:6543/postgres';
const PROD_DIRECT =
  'postgres://postgres.prodrefuvrcwgyzbt:prod-password-0123@pooler.example.com:5432/postgres';
const PROD_AUTH = 'prod-auth-secret-that-is-long-enough-000000';
const PREVIEW = {
  PREVIEW_DATABASE_URL: 'postgres://postgres.previewref:p@pooler.example.com:6543/postgres',
  PREVIEW_DIRECT_URL: 'postgres://postgres.previewref:p@pooler.example.com:5432/postgres',
  PREVIEW_BETTER_AUTH_SECRET: 'preview-auth-secret-that-is-long-enough-00',
};

const byTarget = (entry, secrets, standIns) =>
  Object.fromEntries(planTargets(entry, secrets, standIns).map((t) => [t.target, t]));

const plans = (secrets = {}) => ({
  crm: [
    ['DATABASE_URL', PROD_DB, SECRET],
    ['DATABASE_URL_UNPOOLED', PROD_DIRECT, SECRET],
    ['BETTER_AUTH_SECRET', PROD_AUTH, SECRET],
    ['WEBHOOK_KDF_SECRET', 'kdf', SECRET],
    ...(secrets.WEBHOOK_KDF_SECRET_PREVIOUS
      ? [['WEBHOOK_KDF_SECRET_PREVIOUS', secrets.WEBHOOK_KDF_SECRET_PREVIOUS, SECRET]]
      : []),
    ['BETTER_AUTH_URL', 'https://crm.example.com', PUBLIC],
  ],
  wms: [
    ['DATABASE_URL', PROD_DB, SECRET],
    ['DIRECT_URL', PROD_DIRECT, SECRET],
    ['INTEGRATION_KEY', 'integration', SECRET],
    ...(secrets.INTEGRATION_KEY_PREVIOUS
      ? [['INTEGRATION_KEY_PREVIOUS', secrets.INTEGRATION_KEY_PREVIOUS, SECRET]]
      : []),
    ...(secrets.CRON_SECRET ? [['CRON_SECRET', secrets.CRON_SECRET, SECRET]] : []),
  ],
});

/** A run in the middle of a key rotation (F-118): the previous keys are pushed too. */
const ROTATING = {
  CRON_SECRET: 'cron',
  WEBHOOK_KDF_SECRET_PREVIOUS: 'previous-kdf',
  INTEGRATION_KEY_PREVIOUS: 'previous-integration',
};

describe('planTargets', () => {
  it('keeps the previous keys of a rotation in production only', () => {
    const entries = Object.values(plans(ROTATING))
      .flat()
      .filter(([key]) => key.endsWith('_PREVIOUS'));
    assert.deepEqual(entries.map(([key]) => key).sort(), [
      'INTEGRATION_KEY_PREVIOUS',
      'WEBHOOK_KDF_SECRET_PREVIOUS',
    ]);
    for (const entry of entries) {
      const t = byTarget(entry, PREVIEW);
      assert.deepEqual(t.production, { target: 'production', value: entry[1], sensitive: true });
      assert.equal(t.preview.value, null);
      assert.equal(t.development.value, null);
      assert.deepEqual(removalsFor([], { preview: [entry[0]], development: [entry[0]] }), [
        [entry[0], 'preview'],
        [entry[0], 'development'],
      ]);
    }
  });

  it('never sends a secret to preview or development without a PREVIEW_ key', () => {
    for (const vars of Object.values(plans()))
      for (const entry of vars) {
        if (entry[2] !== SECRET) continue;
        const t = byTarget(entry, {});
        assert.equal(t.production.value, entry[1]);
        assert.equal(t.preview.value, null, `${entry[0]} reached preview`);
        assert.equal(t.development.value, null, `${entry[0]} reached development`);
      }
  });

  it('treats an entry with no kind, or an unknown kind, as a secret', () => {
    for (const entry of [
      ['NEW_TOKEN', 'shh'],
      ['NEW_TOKEN', 'shh', 'publik'],
    ]) {
      const t = byTarget(entry, PREVIEW);
      assert.deepEqual(t.production, { target: 'production', value: 'shh', sensitive: true });
      assert.equal(t.preview.value, null);
      assert.equal(t.development.value, null);
    }
  });

  it('uses a PREVIEW_ key for preview only, never for production or development', () => {
    const cases = [
      ['DATABASE_URL', PROD_DB, 'PREVIEW_DATABASE_URL'],
      ['DIRECT_URL', PROD_DIRECT, 'PREVIEW_DIRECT_URL'],
      ['DATABASE_URL_UNPOOLED', PROD_DIRECT, 'PREVIEW_DIRECT_URL'],
      ['BETTER_AUTH_SECRET', PROD_AUTH, 'PREVIEW_BETTER_AUTH_SECRET'],
    ];
    for (const [key, prod, previewKey] of cases) {
      const t = byTarget([key, prod, SECRET], PREVIEW);
      assert.equal(t.production.value, prod);
      assert.equal(t.preview.value, PREVIEW[previewKey]);
      assert.equal(t.development.value, null);
    }
  });

  it('gives other secrets no preview value even when a PREVIEW_ key of that name exists', () => {
    const t = byTarget(['HEALTH_TOKEN', 'prod-health', SECRET], { PREVIEW_HEALTH_TOKEN: 'prod-health' });
    assert.equal(t.preview.value, null);
    assert.equal(t.development.value, null);
  });

  it('marks every pushed secret sensitive on every target', () => {
    for (const vars of Object.values(plans(ROTATING)))
      for (const entry of vars)
        for (const t of planTargets(entry, PREVIEW))
          if (entry[2] === SECRET && t.value !== null)
            assert.equal(t.sensitive, true, `${entry[0]} ${t.target}`);
  });

  it('sends PUBLIC everywhere, PRODUCTION to production only, and removes null everywhere', () => {
    const pub = byTarget(['BETTER_AUTH_URL', 'https://crm.example.com', PUBLIC], {});
    assert.deepEqual(
      Object.values(pub).map((t) => [t.value, t.sensitive]),
      [
        ['https://crm.example.com', false],
        ['https://crm.example.com', false],
        ['https://crm.example.com', false],
      ],
    );
    const prod = byTarget(['EMAIL_FROM', 'a@example.com', PRODUCTION], {});
    assert.equal(prod.production.value, 'a@example.com');
    assert.equal(prod.preview.value, null);
    assert.equal(prod.development.value, null);
    const gone = planTargets(['KITSTAK_PREVIEW_ORGS', null, PUBLIC], {});
    assert.ok(gone.every((t) => t.value === null));
  });
});

describe('previewLeaks', () => {
  it('passes separate preview values', () => {
    assert.deepEqual(previewLeaks(plans(), PREVIEW, ['prodrefuvrcwgyzbt']), []);
  });

  it('fires when a preview value equals any production secret', () => {
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: PROD_DB }, []);
    assert.ok(
      leaks.some((l) => l.startsWith('PREVIEW_DATABASE_URL') && l.endsWith('contains a production secret.')),
    );
    const crossed = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DIRECT_URL: PROD_DB }, []);
    assert.ok(crossed.some((l) => l.startsWith('PREVIEW_DIRECT_URL')));
    const auth = previewLeaks(plans(), { ...PREVIEW, PREVIEW_BETTER_AUTH_SECRET: PROD_AUTH }, []);
    assert.ok(auth.some((l) => l.startsWith('PREVIEW_BETTER_AUTH_SECRET')));
  });

  it('fires when a preview database URL names the production project', () => {
    const url = 'postgres://postgres.prodrefuvrcwgyzbt:other@db.example.com:5432/postgres';
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: url }, ['prodrefuvrcwgyzbt']);
    assert.ok(leaks.some((l) => l.endsWith('names the production database (its password or project ref).')));
  });

  it('never prints a value', () => {
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: PROD_DB }, ['prodrefuvrcwgyzbt']);
    for (const line of leaks)
      assert.ok(!line.includes('prod-password-0123') && !line.includes('prodrefuvrcwgyzbt'), line);
  });
});

describe('stand ins', () => {
  const standIns = makeStandIns();

  it('are used on preview only when the PREVIEW_ key is absent, never on production or development', () => {
    for (const key of STAND_IN_KEYS) {
      const t = byTarget([key, 'prod-value', SECRET], {}, standIns);
      assert.equal(t.production.value, 'prod-value');
      assert.equal(t.preview.value, standIns[key]);
      assert.equal(t.preview.from, 'a stand in');
      assert.equal(t.preview.sensitive, true);
      assert.equal(t.development.value, null);
      const own = byTarget([key, 'prod-value', SECRET], PREVIEW, standIns);
      assert.notEqual(own.preview.value, standIns[key], `${key} ignored its PREVIEW_ key`);
      assert.match(own.preview.from, /^PREVIEW_/);
    }
  });

  it('cover no other secret', () => {
    for (const key of ['CRON_SECRET', 'HEALTH_TOKEN', 'INTEGRATION_KEY', 'WEBHOOK_KDF_SECRET']) {
      const t = byTarget([key, 'prod-value', SECRET], {}, standIns);
      assert.equal(t.preview.value, null, key);
    }
  });

  it('give a database URL every env.ts accepts that can never connect', () => {
    assert.match(NO_PREVIEW_DATABASE_URL, /^postgres(ql)?:\/\//);
    assert.doesNotMatch(NO_PREVIEW_DATABASE_URL, /sslmode/);
    assert.equal(new URL(NO_PREVIEW_DATABASE_URL).hostname.endsWith('.invalid'), true);
  });

  it('make a new random sign in secret each run, long enough for every app', () => {
    const a = makeStandIns().BETTER_AUTH_SECRET;
    const b = makeStandIns().BETTER_AUTH_SECRET;
    assert.notEqual(a, b);
    assert.ok(a.length >= 32, `only ${a.length} characters`);
  });

  it('never trip the guard, which still fires for a copied production value', () => {
    assert.deepEqual(previewLeaks(plans(), {}, ['prodrefuvrcwgyzbt'], standIns), []);
    const leaks = previewLeaks(plans(), { PREVIEW_DATABASE_URL: PROD_DB }, ['prodrefuvrcwgyzbt'], standIns);
    assert.ok(
      leaks.some((l) => l.startsWith('PREVIEW_DATABASE_URL') && l.endsWith('contains a production secret.')),
    );
  });

  it('are listed only for absent PREVIEW_ keys', () => {
    assert.deepEqual(standInsUsed({}), STAND_IN_KEYS);
    assert.deepEqual(standInsUsed({ PREVIEW_DATABASE_URL: 'x' }), [
      'DIRECT_URL',
      'DATABASE_URL_UNPOOLED',
      'BETTER_AUTH_SECRET',
    ]);
    assert.deepEqual(standInsUsed(PREVIEW), []);
  });
});

describe('previewNotice', () => {
  it('says previews have no database and names the stand ins when PREVIEW_DATABASE_URL is missing', () => {
    const line = previewNotice({});
    assert.match(line, /^Previews will have no database until the owner sets up a separate preview database/);
    assert.match(line, /DATABASE_URL, DIRECT_URL, DATABASE_URL_UNPOOLED get a URL that cannot connect/);
    assert.match(line, /BETTER_AUTH_SECRET gets a new random value/);
  });

  it('names only the stand ins used when some keys are set, and nothing when all are', () => {
    const line = previewNotice({ PREVIEW_DATABASE_URL: 'x', PREVIEW_DIRECT_URL: 'y' });
    assert.equal(
      line,
      'Preview stand ins: BETTER_AUTH_SECRET gets a new random value. No production secret is pushed to preview or development; the check at the end of the run confirms what Vercel holds.',
    );
    assert.equal(previewNotice(PREVIEW), null);
  });
});

describe('previewLeaks, substrings', () => {
  it('fires when a preview value contains a production secret, not only when it equals one', () => {
    const wrapped = `${PROD_DB}?sslmode=require`;
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: wrapped }, []);
    assert.ok(
      leaks.some((l) => l.startsWith('PREVIEW_DATABASE_URL') && l.endsWith('contains a production secret.')),
    );
    const auth = previewLeaks(plans(), { ...PREVIEW, PREVIEW_BETTER_AUTH_SECRET: `x${PROD_AUTH}x` }, []);
    assert.ok(auth.some((l) => l.startsWith('PREVIEW_BETTER_AUTH_SECRET')));
  });

  it('fires when a preview value contains the production database password or project ref', () => {
    const withPassword = 'postgres://postgres.previewref:prod-password-0123@other.example.com:5432/postgres';
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DIRECT_URL: withPassword }, [
      'prodrefuvrcwgyzbt',
      'prod-password-0123',
    ]);
    assert.ok(
      leaks.some((l) => l.startsWith('PREVIEW_DIRECT_URL') && l.includes('names the production database')),
    );
    const withRef = 'postgres://u:p@db.prodrefuvrcwgyzbt.supabase.co:5432/postgres';
    const ref = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: withRef }, [
      'prodrefuvrcwgyzbt',
      'prod-password-0123',
    ]);
    assert.ok(ref.some((l) => l.startsWith('PREVIEW_DATABASE_URL')));
  });

  it('ignores empty or missing markers', () => {
    assert.deepEqual(previewLeaks(plans(), PREVIEW, ['', undefined, 'prodrefuvrcwgyzbt']), []);
  });
});

describe('parseEnvLs', () => {
  const sample = [
    'Vercel CLI 44.2.0',
    'Retrieving project…',
    '> Environment Variables found for kitstak/crm [312ms]',
    '',
    ' name                       value               environments                        created',
    ' BETTER_AUTH_URL            Encrypted           Preview                             3d ago',
    ' DATABASE_URL               Encrypted           Preview                             3d ago',
    ' POSTGRES_URL               Encrypted           Production, Preview, Development    40d ago',
    ' NEXT_PUBLIC_CRM_URL        Encrypted           Preview                             3d ago',
    '',
  ].join('\n');

  it('reads the names in the first column and nothing else', () => {
    assert.deepEqual(parseEnvLs(sample), [
      'BETTER_AUTH_URL',
      'DATABASE_URL',
      'POSTGRES_URL',
      'NEXT_PUBLIC_CRM_URL',
    ]);
  });

  it('reads no names from an empty list', () => {
    assert.deepEqual(
      parseEnvLs('Vercel CLI 44.2.0\n> No Environment Variables found for kitstak/crm [200ms]\n'),
      [],
    );
    assert.deepEqual(parseEnvLs(undefined), []);
  });
});

describe('checkPreviewListing', () => {
  const vars = plans().crm;
  const check = (target, listed) =>
    checkPreviewListing({
      project: 'crm',
      target,
      listed,
      planned: plannedKeys(vars, target, {}, makeStandIns()),
    });

  it('passes when preview holds exactly the planned keys', () => {
    const planned = plannedKeys(vars, 'preview', {}, makeStandIns());
    assert.deepEqual([...planned].sort(), [
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
      'DATABASE_URL',
      'DATABASE_URL_UNPOOLED',
    ]);
    assert.deepEqual(check('preview', [...planned]), { problems: [], notes: [] });
  });

  it('fails on a key nobody planned, and on any POSTGRES_ or SUPABASE_ key', () => {
    const planned = plannedKeys(vars, 'preview', {}, makeStandIns());
    const { problems } = check('preview', [
      ...planned,
      'WEBHOOK_KDF_SECRET',
      'POSTGRES_URL',
      'SUPABASE_JWT_SECRET',
    ]);
    assert.equal(problems.length, 3);
    assert.ok(problems[0].startsWith('WEBHOOK_KDF_SECRET on crm (preview): not put there'));
    assert.ok(problems[1].startsWith('POSTGRES_URL on crm (preview): added outside this script'));
    assert.ok(problems[2].startsWith('SUPABASE_JWT_SECRET on crm (preview): added outside this script'));
  });

  it('allows no secret on development', () => {
    assert.deepEqual([...plannedKeys(vars, 'development', {}, makeStandIns())], ['BETTER_AUTH_URL']);
    assert.deepEqual(check('development', ['BETTER_AUTH_URL', 'DATABASE_URL']).problems, [
      'DATABASE_URL on crm (development): not put there by this script.',
    ]);
  });

  it('only notes a planned key missing from a listing that may be cut short', () => {
    const { problems, notes } = check('preview', ['BETTER_AUTH_URL', 'DATABASE_URL']);
    assert.deepEqual(problems, []);
    assert.deepEqual(notes.sort(), [
      'BETTER_AUTH_SECRET on crm (preview): not in the listing; check `vercel env ls preview` by hand.',
      'DATABASE_URL_UNPOOLED on crm (preview): not in the listing; check `vercel env ls preview` by hand.',
    ]);
  });

  it('fails when the listing shows none of the planned keys, because nothing was checked', () => {
    const { problems } = check('development', []);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /could not be read and nothing was checked/);
  });
});

describe('removalsFor', () => {
  const vars = [
    ['DATABASE_URL', PROD_DB, SECRET],
    ['BETTER_AUTH_URL', 'https://crm.example.com', PUBLIC],
    ['KITSTAK_PREVIEW_ORGS', null, PUBLIC],
  ];
  const listing = (target) =>
    parseEnvLs(
      [
        `> Environment Variables found for kitstak/crm`,
        ' name                 value        environments     created',
        ...{
          production: ['DATABASE_URL', 'BETTER_AUTH_URL', 'STRIPE_SECRET_KEY', 'SOMETHING_ELSE'],
          preview: [
            'DATABASE_URL',
            'BETTER_AUTH_URL',
            'WEBHOOK_KDF_SECRET',
            'KITSTAK_PREVIEW_ORGS',
            'OTHER_FLAG',
          ],
          development: ['CRON_SECRET'],
        }[target].map((key) => ` ${key.padEnd(20)} Encrypted    ${target}     1d ago`),
      ].join('\n'),
    );

  it('removes only listed keys: planned ones anywhere, and any secret on preview and development', () => {
    const listed = {
      production: listing('production'),
      preview: listing('preview'),
      development: listing('development'),
    };
    assert.deepEqual(removalsFor(vars, listed), [
      ['DATABASE_URL', 'production'],
      ['BETTER_AUTH_URL', 'production'],
      ['DATABASE_URL', 'preview'],
      ['BETTER_AUTH_URL', 'preview'],
      ['WEBHOOK_KDF_SECRET', 'preview'],
      ['KITSTAK_PREVIEW_ORGS', 'preview'],
      ['CRON_SECRET', 'development'],
    ]);
  });

  it('removes nothing that is not listed', () => {
    assert.deepEqual(removalsFor(vars, { production: [], preview: [], development: [] }), []);
  });
});

describe('pushOrder', () => {
  const vars = [
    ['DATABASE_URL', PROD_DB, SECRET],
    ['BETTER_AUTH_URL', 'https://crm.example.com', PUBLIC],
    ['EMAIL_FROM', 'mail@example.com', PRODUCTION],
    ['KITSTAK_PREVIEW_ORGS', null, PUBLIC],
  ];
  const planned = vars.flatMap((entry) =>
    planTargets(entry, PREVIEW, {}).map((t) => ({ key: entry[0], ...t })),
  );
  const removals = [
    ['DATABASE_URL', 'production'],
    ['BETTER_AUTH_URL', 'production'],
    ['EMAIL_FROM', 'production'],
    ['KITSTAK_PREVIEW_ORGS', 'production'],
    ['DATABASE_URL', 'preview'],
    ['WEBHOOK_KDF_SECRET', 'preview'],
    ['CRON_SECRET', 'development'],
  ];
  const steps = pushOrder(removals, planned);
  const names = steps.map((s) => `${s.op} ${s.key} ${s.target}`);

  it('touches production only after every preview and development step', () => {
    const firstProduction = steps.findIndex((s) => s.target === 'production');
    assert.ok(firstProduction > 0);
    assert.ok(steps.slice(firstProduction).every((s) => s.target === 'production'));
  });

  it('adds each production key back right after removing it', () => {
    assert.deepEqual(
      names.filter((n) => n.endsWith(' production')),
      [
        'rm DATABASE_URL production',
        'add DATABASE_URL production',
        'rm BETTER_AUTH_URL production',
        'add BETTER_AUTH_URL production',
        'rm EMAIL_FROM production',
        'add EMAIL_FROM production',
        'rm KITSTAK_PREVIEW_ORGS production',
      ],
    );
  });

  it('removes and adds preview and development as planned, values and sensitivity kept', () => {
    assert.deepEqual(
      names.filter((n) => !n.endsWith(' production')),
      [
        'rm DATABASE_URL preview',
        'rm WEBHOOK_KDF_SECRET preview',
        'add DATABASE_URL preview',
        'add BETTER_AUTH_URL preview',
        'rm CRON_SECRET development',
        'add BETTER_AUTH_URL development',
      ],
    );
    const previewDb = steps.find((s) => s.op === 'add' && s.key === 'DATABASE_URL' && s.target === 'preview');
    assert.equal(previewDb.value, PREVIEW.PREVIEW_DATABASE_URL);
    assert.equal(previewDb.sensitive, true);
  });

  it('a failure at any step leaves production missing at most one key', () => {
    const prodKeys = new Set(['DATABASE_URL', 'BETTER_AUTH_URL', 'EMAIL_FROM']);
    for (let fail = 0; fail < steps.length; fail++) {
      const held = new Set(prodKeys);
      for (const step of steps.slice(0, fail))
        if (step.target === 'production') step.op === 'rm' ? held.delete(step.key) : held.add(step.key);
      const missing = [...prodKeys].filter((key) => !held.has(key));
      assert.ok(missing.length <= 1, `failing at step ${fail} loses ${missing.join(', ')}`);
    }
  });

  it('still removes a listed production key the plan sets to nothing', () => {
    assert.deepEqual(pushOrder([['OLD_FLAG', 'production']], []), [
      { op: 'rm', key: 'OLD_FLAG', target: 'production' },
    ]);
  });
});

describe('SECRET_KEYS', () => {
  it('lists every secret the plans use and the ones named in the review', () => {
    for (const vars of Object.values(plans(ROTATING)))
      for (const [key, , kind] of vars) if (kind === SECRET) assert.ok(SECRET_KEYS.includes(key), key);
    for (const key of [
      'CRON_SECRET',
      'BLOB_READ_WRITE_TOKEN',
      'HEALTH_TOKEN',
      'WEBHOOK_KDF_SECRET',
      'WEBHOOK_KDF_SECRET_PREVIOUS',
      'INTEGRATION_KEY',
      'INTEGRATION_KEY_PREVIOUS',
      'SUPABASE_SERVICE_ROLE_KEY',
      'SUPABASE_JWT_SECRET',
      'DATABASE_URL',
      'DATABASE_URL_UNPOOLED',
      'DIRECT_URL',
      'PULSE_OWNER_DATABASE_URL',
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'RESEND_API_KEY',
      'GOOGLE_CLIENT_SECRET',
      'MICROSOFT_CLIENT_SECRET',
    ])
      assert.ok(SECRET_KEYS.includes(key), key);
  });
});

describe('previewLeaks, short values and stand ins', () => {
  it('never checks stand ins, so a short password such as "none" can not block a run', () => {
    const standIns = makeStandIns();
    assert.deepEqual(previewLeaks(plans(), {}, ['none', 'prodrefuvrcwgyzbt'], standIns), []);
    const t = planTargets(['DATABASE_URL', PROD_DB, SECRET], {}, standIns).find(
      (x) => x.target === 'preview',
    );
    assert.equal(t.from, STAND_IN);
  });

  it('matches a marker under 12 characters only by equality', () => {
    const contains = previewLeaks(
      plans(),
      { ...PREVIEW, PREVIEW_DATABASE_URL: 'postgres://none:x@a.example.com/none' },
      ['none'],
    );
    assert.deepEqual(contains, []);
    const equal = previewLeaks(plans(), { ...PREVIEW, PREVIEW_BETTER_AUTH_SECRET: 'none' }, ['none']);
    assert.ok(
      equal.some(
        (l) => l.startsWith('PREVIEW_BETTER_AUTH_SECRET') && l.includes('names the production database'),
      ),
    );
  });

  it('matches a marker of 12 characters or more as a substring', () => {
    const leaks = previewLeaks(
      plans(),
      { ...PREVIEW, PREVIEW_DATABASE_URL: 'postgres://u:abcdefghijkl@a.example.com/x' },
      ['abcdefghijkl'],
    );
    assert.ok(leaks.some((l) => l.startsWith('PREVIEW_DATABASE_URL')));
  });
});
