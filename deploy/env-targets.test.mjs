// node --test deploy/env-targets.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  NO_PREVIEW_DATABASE_URL,
  SECRET_KEYS,
  isNotFoundError,
  parseEnvLs,
  plannedKeys,
  unexpectedPreviewKeys,
  PRODUCTION,
  PUBLIC,
  SECRET,
  STAND_IN_KEYS,
  makeStandIns,
  planTargets,
  previewLeaks,
  previewNotice,
  standInsUsed,
} from './env-targets.mjs';

const PROD_DB = 'postgres://postgres.prodref:prod-pass@pooler.example.com:6543/postgres';
const PROD_DIRECT = 'postgres://postgres.prodref:prod-pass@pooler.example.com:5432/postgres';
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
    ['BETTER_AUTH_URL', 'https://crm.example.com', PUBLIC],
  ],
  wms: [
    ['DATABASE_URL', PROD_DB, SECRET],
    ['DIRECT_URL', PROD_DIRECT, SECRET],
    ['INTEGRATION_KEY', 'integration', SECRET],
    ...(secrets.CRON_SECRET ? [['CRON_SECRET', secrets.CRON_SECRET, SECRET]] : []),
  ],
});

describe('planTargets', () => {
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
    for (const vars of Object.values(plans({ CRON_SECRET: 'cron' })))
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
    assert.deepEqual(previewLeaks(plans(), PREVIEW, ['prodref']), []);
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
    const url = 'postgres://postgres.prodref:other@db.example.com:5432/postgres';
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: url }, ['prodref']);
    assert.ok(leaks.some((l) => l.endsWith('names the production database (its password or project ref).')));
  });

  it('never prints a value', () => {
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: PROD_DB }, ['prodref']);
    for (const line of leaks) assert.ok(!line.includes('prod-pass') && !line.includes('prodref'), line);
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
    assert.deepEqual(previewLeaks(plans(), {}, ['prodref'], standIns), []);
    const leaks = previewLeaks(plans(), { PREVIEW_DATABASE_URL: PROD_DB }, ['prodref'], standIns);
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
    const withPassword = 'postgres://postgres.previewref:prod-pass@other.example.com:5432/postgres';
    const leaks = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DIRECT_URL: withPassword }, [
      'prodref',
      'prod-pass',
    ]);
    assert.ok(
      leaks.some((l) => l.startsWith('PREVIEW_DIRECT_URL') && l.includes('names the production database')),
    );
    const withRef = 'postgres://u:p@db.prodref.supabase.co:5432/postgres';
    const ref = previewLeaks(plans(), { ...PREVIEW, PREVIEW_DATABASE_URL: withRef }, [
      'prodref',
      'prod-pass',
    ]);
    assert.ok(ref.some((l) => l.startsWith('PREVIEW_DATABASE_URL')));
  });

  it('ignores empty or missing markers', () => {
    assert.deepEqual(previewLeaks(plans(), PREVIEW, ['', undefined, 'prodref']), []);
  });
});

describe('isNotFoundError', () => {
  it('accepts only a clear "not found" for an environment variable', () => {
    assert.equal(isNotFoundError('Error: The Environment Variable "CRON_SECRET" was not found.'), true);
    assert.equal(isNotFoundError('Error: Environment Variable CRON_SECRET not found in preview'), true);
    assert.equal(isNotFoundError('Error: Project not found'), false);
    assert.equal(isNotFoundError('Error: You do not have access to this team'), false);
    assert.equal(isNotFoundError('getaddrinfo ENOTFOUND api.vercel.com'), false);
    assert.equal(isNotFoundError(''), false);
    assert.equal(isNotFoundError(undefined), false);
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

describe('unexpectedPreviewKeys', () => {
  const vars = plans().crm;

  it('passes when preview holds exactly the planned keys', () => {
    const planned = plannedKeys(vars, 'preview', {}, makeStandIns());
    assert.deepEqual([...planned].sort(), [
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
      'DATABASE_URL',
      'DATABASE_URL_UNPOOLED',
    ]);
    assert.deepEqual(
      unexpectedPreviewKeys({ project: 'crm', target: 'preview', listed: [...planned], planned }),
      [],
    );
  });

  it('fails on a key nobody planned, and on any POSTGRES_ or SUPABASE_ key', () => {
    const planned = plannedKeys(vars, 'preview', {}, makeStandIns());
    const listed = [...planned, 'WEBHOOK_KDF_SECRET', 'POSTGRES_URL', 'SUPABASE_JWT_SECRET'];
    const problems = unexpectedPreviewKeys({ project: 'crm', target: 'preview', listed, planned });
    assert.equal(problems.length, 3);
    assert.ok(problems[0].startsWith('WEBHOOK_KDF_SECRET on crm (preview): not put there'));
    assert.ok(problems[1].startsWith('POSTGRES_URL on crm (preview): added outside this script'));
    assert.ok(problems[2].startsWith('SUPABASE_JWT_SECRET on crm (preview): added outside this script'));
  });

  it('allows no secret on development, and fails when the output could not be read', () => {
    const planned = plannedKeys(vars, 'development', {}, makeStandIns());
    assert.deepEqual([...planned], ['BETTER_AUTH_URL']);
    const dev = unexpectedPreviewKeys({
      project: 'crm',
      target: 'development',
      listed: ['BETTER_AUTH_URL', 'DATABASE_URL'],
      planned,
    });
    assert.deepEqual(dev, ['DATABASE_URL on crm (development): not put there by this script.']);
    const unread = unexpectedPreviewKeys({ project: 'crm', target: 'development', listed: [], planned });
    assert.equal(unread.length, 1);
    assert.match(unread[0], /could not read it/);
  });
});

describe('SECRET_KEYS', () => {
  it('lists every secret the plans use and the ones named in the review', () => {
    for (const vars of Object.values(plans({ CRON_SECRET: 'cron' })))
      for (const [key, , kind] of vars) if (kind === SECRET) assert.ok(SECRET_KEYS.includes(key), key);
    for (const key of [
      'CRON_SECRET',
      'BLOB_READ_WRITE_TOKEN',
      'HEALTH_TOKEN',
      'WEBHOOK_KDF_SECRET',
      'INTEGRATION_KEY',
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
