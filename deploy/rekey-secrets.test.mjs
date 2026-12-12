// node --test deploy/rekey-secrets.test.mjs
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  assertWmsSchemaName,
  classify,
  crmCodec,
  describeDatabase,
  describePlan,
  keysFromEnv,
  parseArgs,
  planRows,
  rekeyApp,
  rekeyValue,
  wmsCodec,
  wmsLocations,
  wmsSchemasFrom,
} from './rekey-secrets.mjs';

const CRM_OLD = 'old-webhook-kdf-secret-0123456789abcdef';
const CRM_NEW = 'new-webhook-kdf-secret-0123456789abcdef';
const WMS_OLD = randomBytes(32).toString('hex');
const WMS_NEW = randomBytes(32).toString('base64');
const crmEnv = { OLD_WEBHOOK_KDF_SECRET: CRM_OLD, NEW_WEBHOOK_KDF_SECRET: CRM_NEW };
const wmsEnv = { OLD_INTEGRATION_KEY: WMS_OLD, NEW_INTEGRATION_KEY: WMS_NEW };
const crmKeys = keysFromEnv(crmCodec, crmEnv);
const wmsKeys = keysFromEnv(wmsCodec, wmsEnv);
const OTHER = randomBytes(32);

describe('CRM secrets with spaces or a line break', () => {
  it('derives the key from the secret exactly as given, as the CRM does', () => {
    const padded = `${CRM_NEW}\n`;
    const expected = createHash('sha256').update(`kitstak:webhook-secret:v1:${padded}`).digest();
    assert.ok(crmCodec.keyFrom(padded, 'X').equals(expected));
    assert.ok(!crmCodec.keyFrom(padded, 'X').equals(crmCodec.keyFrom(CRM_NEW, 'X')));
  });

  it('treats a secret and the same secret with a trailing line break as two keys', () => {
    const keys = keysFromEnv(crmCodec, {
      OLD_WEBHOOK_KDF_SECRET: CRM_NEW,
      NEW_WEBHOOK_KDF_SECRET: `${CRM_NEW}\n`,
    });
    assert.ok(!keys.old.equals(keys.new));
  });
});

describe('codecs', () => {
  it('write the formats the apps read', () => {
    const crm = crmCodec.seal(crmKeys.old, 'whsec_abc');
    assert.match(crm, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    assert.equal(crmCodec.open(crmKeys.old, crm), 'whsec_abc');
    const wms = wmsCodec.seal(wmsKeys.old, '{"password":"pw"}');
    assert.match(wms, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    assert.equal(wmsCodec.open(wmsKeys.old, wms), '{"password":"pw"}');
  });

  it('refuse the wrong key and the wrong format', () => {
    assert.throws(() => crmCodec.open(crmKeys.new, crmCodec.seal(crmKeys.old, 'x')));
    assert.throws(() => wmsCodec.open(wmsKeys.new, wmsCodec.seal(wmsKeys.old, 'x')));
    assert.throws(() => crmCodec.open(crmKeys.old, wmsCodec.seal(crmKeys.old, 'x')));
    assert.throws(() => wmsCodec.open(wmsKeys.old, 'v1.bad.token.x'));
    assert.throws(() => wmsCodec.open(wmsKeys.old, 'v2.a.b.c'));
  });

  it('derive the CRM key from the KDF secret and read the WMS key as hex or base64', () => {
    assert.equal(crmCodec.keyFrom(CRM_OLD, 'X').length, 32);
    const raw = randomBytes(32);
    assert.deepEqual(wmsCodec.keyFrom(raw.toString('hex'), 'X'), raw);
    assert.deepEqual(wmsCodec.keyFrom(raw.toString('base64'), 'X'), raw);
  });
});

describe('keysFromEnv', () => {
  it('names a missing variable and never a value', () => {
    assert.throws(() => keysFromEnv(crmCodec, { NEW_WEBHOOK_KDF_SECRET: CRM_NEW }), /OLD_WEBHOOK_KDF_SECRET/);
    assert.throws(() => keysFromEnv(wmsCodec, {}), /OLD_INTEGRATION_KEY and NEW_INTEGRATION_KEY/);
  });

  it('refuses malformed keys, naming the variable only', () => {
    for (const [codec, env, name] of [
      [crmCodec, { ...crmEnv, NEW_WEBHOOK_KDF_SECRET: 'short-secret' }, /NEW_WEBHOOK_KDF_SECRET/],
      [wmsCodec, { ...wmsEnv, OLD_INTEGRATION_KEY: 'abcd' }, /OLD_INTEGRATION_KEY/],
    ]) {
      const error = (() => {
        try {
          keysFromEnv(codec, env);
        } catch (e) {
          return e;
        }
      })();
      assert.match(error.message, name);
      assert.ok(!error.message.includes('short-secret') && !error.message.includes('abcd'));
    }
  });

  it('refuses the same key twice, also when written two ways', () => {
    assert.throws(
      () => keysFromEnv(crmCodec, { OLD_WEBHOOK_KDF_SECRET: CRM_OLD, NEW_WEBHOOK_KDF_SECRET: CRM_OLD }),
      /same key/,
    );
    const raw = randomBytes(32);
    assert.throws(
      () =>
        keysFromEnv(wmsCodec, {
          OLD_INTEGRATION_KEY: raw.toString('hex'),
          NEW_INTEGRATION_KEY: raw.toString('base64'),
        }),
      /same key/,
    );
  });
});

describe('planning', () => {
  it('sorts values into new key, old key and unreadable', () => {
    const rows = [
      { id: 'a', value: wmsCodec.seal(wmsKeys.new, '{}') },
      { id: 'b', value: wmsCodec.seal(wmsKeys.old, '{"k":"v"}') },
      { id: 'c', value: wmsCodec.seal(OTHER, '{}') },
      { id: 'd', value: 'not a ciphertext' },
    ];
    assert.equal(classify(wmsCodec, wmsKeys, rows[0].value), 'new');
    assert.equal(classify(wmsCodec, wmsKeys, rows[1].value), 'old');
    const plan = planRows(wmsCodec, wmsKeys, rows);
    assert.deepEqual(plan.onNew, ['a']);
    assert.deepEqual(
      plan.toRekey.map((row) => row.id),
      ['b'],
    );
    assert.deepEqual(plan.unreadable, ['c', 'd']);
  });

  it('reports counts and ids, never a value, plaintext or key', () => {
    const value = crmCodec.seal(crmKeys.old, 'whsec_plaintext');
    const plan = planRows(crmCodec, crmKeys, [
      { id: 'w1', value },
      { id: 'w2', value: 'v1:x:y:z' },
    ]);
    const text = describePlan('crm.webhooks.secret_ciphertext', plan).join('\n');
    assert.match(text, /0 on the new key, 1 on the old key \(re-encrypt\), 1 unreadable/);
    assert.match(text, /re-encrypt: w1/);
    assert.match(text, /unreadable: w2/);
    for (const secret of [value, 'whsec_plaintext', CRM_OLD, CRM_NEW, 'v1:x:y:z'])
      assert.ok(!text.includes(secret));
  });

  it('re-encrypts to the new key and the same plaintext', () => {
    const value = crmCodec.seal(crmKeys.old, 'whsec_abc');
    const next = rekeyValue(crmCodec, crmKeys, value);
    assert.notEqual(next, value);
    assert.equal(crmCodec.open(crmKeys.new, next), 'whsec_abc');
    assert.throws(() => crmCodec.open(crmKeys.old, next));
    assert.throws(() => rekeyValue(crmCodec, crmKeys, crmCodec.seal(OTHER, 'x')));
  });
});

describe('schema names', () => {
  it('accepts only wms and wms_<32 lowercase hex>', () => {
    const hex = 'wms_0123456789abcdef0123456789abcdef';
    assert.equal(assertWmsSchemaName('wms'), 'wms');
    assert.equal(assertWmsSchemaName(hex), hex);
    for (const bad of [
      'public',
      'crm',
      'wms_0123456789ABCDEF0123456789ABCDEF',
      'wms_123',
      `${hex}"; drop table x; --`,
      'wms ',
      '',
      null,
    ])
      assert.throws(() => assertWmsSchemaName(bad), /not a WMS schema/);
    assert.throws(() => wmsLocations('public'), /not a WMS schema/);
  });

  it('keeps listed names that pass, once each, and returns the rest apart', () => {
    const a = 'wms_0123456789abcdef0123456789abcdef';
    assert.deepEqual(wmsSchemasFrom([a, 'wms', a, 'evil"name']), {
      schemas: [a, 'wms'].sort(),
      skipped: ['evil"name'],
    });
  });

  it('labels every WMS location the script covers', () => {
    assert.deepEqual(
      wmsLocations('wms').map((location) => location.label),
      [
        'wms.channel_connections.credentials_enc',
        'wms.carrier_connections.credentials_enc',
        'wms.apps.settings.__sealed',
        'wms.company_settings.defaults.mail.secret',
      ],
    );
  });
});

describe('command line', () => {
  it('needs --crm or --wms and refuses unknown flags', () => {
    assert.deepEqual(parseArgs(['--wms']), {
      apps: ['wms'],
      apply: false,
      leaveUnreadable: false,
      help: false,
    });
    assert.deepEqual(parseArgs(['--apply', '--crm', '--wms', '--leave-unreadable']).apps, ['crm', 'wms']);
    assert.throws(() => parseArgs([]), /--crm, --wms or both/);
    assert.throws(() => parseArgs(['--crm', '--force']), /Unknown argument: --force/);
  });

  it('shows the database without its user or password', () => {
    const shown = describeDatabase('postgres://postgres.ref:s3cret-pw@pooler.example.com:5432/postgres');
    assert.equal(shown, 'pooler.example.com:5432/postgres');
    assert.throws(() => describeDatabase('not a url'), /DATABASE_URL/);
  });
});

/** An in-memory database: one store per location, transactions that roll back when they throw. */
function fakeDb(stores, { exists = () => true, beforeWrite } = {}) {
  const writes = [];
  const locations = Object.keys(stores).map((label) => ({
    label,
    table: label,
    schema: 'wms',
    read: async () => stores[label].filter((row) => row.value !== null).map((row) => ({ ...row })),
    write: async (_tx, id, oldValue, newValue) => {
      beforeWrite?.(label, id);
      const row = stores[label].find((r) => r.id === id && r.value === oldValue);
      if (!row) return 0;
      row.value = newValue;
      writes.push(`${label}:${id}`);
      return 1;
    },
  }));
  return {
    writes,
    db: {
      client: {},
      exists: async (_tx, _schema, table) => exists(table),
      locations,
      begin: async (fn) => {
        const snapshot = structuredClone(stores);
        try {
          return await fn({});
        } catch (error) {
          for (const key of Object.keys(stores)) stores[key] = snapshot[key];
          throw error;
        }
      },
    },
  };
}

const sealOld = (text) => wmsCodec.seal(wmsKeys.old, text);
const sealNew = (text) => wmsCodec.seal(wmsKeys.new, text);

describe('rekeyApp', () => {
  it('changes nothing on a dry run', async () => {
    const stores = { one: [{ id: '1', value: sealOld('{"a":"1"}') }] };
    const before = stores.one[0].value;
    const { db, writes } = fakeDb(stores);
    const result = await rekeyApp(db, wmsCodec, wmsKeys);
    assert.equal(result.planned, 1);
    assert.equal(result.rekeyed, 0);
    assert.deepEqual(writes, []);
    assert.equal(stores.one[0].value, before);
  });

  it('re-encrypts old-key values, skips new-key values and is safe to run again', async () => {
    const stores = {
      one: [
        { id: '1', value: sealOld('{"a":"1"}') },
        { id: '2', value: sealNew('{"b":"2"}') },
        { id: '3', value: null },
      ],
      two: [{ id: 'mail', value: sealOld('{"password":"pw"}') }],
    };
    const { db, writes } = fakeDb(stores);
    const first = await rekeyApp(db, wmsCodec, wmsKeys, { apply: true });
    assert.equal(first.rekeyed, 2);
    assert.deepEqual(writes.sort(), ['one:1', 'two:mail']);
    assert.equal(wmsCodec.open(wmsKeys.new, stores.one[0].value), '{"a":"1"}');
    assert.equal(wmsCodec.open(wmsKeys.new, stores.two[0].value), '{"password":"pw"}');
    assert.equal(stores.one[2].value, null);

    const again = await rekeyApp(db, wmsCodec, wmsKeys, { apply: true });
    assert.equal(again.rekeyed, 0);
    assert.equal(writes.length, 2);
  });

  it('stops before writing when a value is unreadable', async () => {
    const stores = {
      one: [
        { id: '1', value: sealOld('{}') },
        { id: '2', value: wmsCodec.seal(OTHER, '{}') },
      ],
    };
    const { db, writes } = fakeDb(stores);
    const result = await rekeyApp(db, wmsCodec, wmsKeys, { apply: true });
    assert.equal(result.aborted, true);
    assert.equal(result.unreadable, 1);
    assert.deepEqual(writes, []);
    assert.doesNotThrow(() => wmsCodec.open(wmsKeys.old, stores.one[0].value));
  });

  it('with --leave-unreadable re-encrypts the rest and leaves the unreadable value as it was', async () => {
    const lost = wmsCodec.seal(OTHER, '{}');
    const stores = {
      one: [
        { id: '1', value: sealOld('{}') },
        { id: '2', value: lost },
      ],
    };
    const { db } = fakeDb(stores);
    const result = await rekeyApp(db, wmsCodec, wmsKeys, { apply: true, leaveUnreadable: true });
    assert.equal(result.aborted, false);
    assert.equal(result.rekeyed, 1);
    assert.equal(stores.one[1].value, lost);
    assert.ok(result.lines.some((line) => line.includes('unreadable: 2')));
  });

  it('rolls everything back when a row changed while it ran', async () => {
    const original = [sealOld('{"a":"1"}'), sealOld('{"b":"2"}')];
    const stores = {
      one: [
        { id: '1', value: original[0] },
        { id: '2', value: original[1] },
      ],
    };
    const { db } = fakeDb(stores, {
      beforeWrite: (label, id) => {
        if (id === '2') stores.one[1].value = sealNew('{"edited":"by the app"}');
      },
    });
    await assert.rejects(rekeyApp(db, wmsCodec, wmsKeys, { apply: true }), /row 2 changed while this ran/);
    assert.equal(stores.one[0].value, original[0]);
  });

  it('skips a table an older schema does not have', async () => {
    const { db } = fakeDb({ one: [{ id: '1', value: sealOld('{}') }] }, { exists: () => false });
    const result = await rekeyApp(db, wmsCodec, wmsKeys, { apply: true });
    assert.equal(result.rekeyed, 0);
    assert.match(result.lines.join('\n'), /no such table, skipped/);
  });
});
