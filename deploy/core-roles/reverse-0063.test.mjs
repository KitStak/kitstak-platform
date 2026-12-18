import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inverse, settings } from './reverse-0063.mjs';

const uri =
  'postgres://postgres.uvrcwgyzbtcujcbdwjom:fixture@aws-1-us-west-1.pooler.supabase.com:5432/postgres';
const fixture = {
  KITSTAK_PUBLIC_ROLLBACK: 'approved',
  PGSSLROOTCERT: 'unused',
  DATABASE_URL: uri,
  DIRECT_URL: uri,
};

test('refuses a different target, incomplete approval and unknown CA', () => {
  for (const part of ['uvrcwgyzbtcujcbdwjom', 'pooler', '5432', '/postgres']) {
    const url = uri.replace(part, 'wrong');
    assert.throws(
      () => settings({ ...fixture, DATABASE_URL: url, DIRECT_URL: url }),
      /Wrong target|Invalid URL/,
    );
  }
  assert.throws(() => settings({ ...fixture, DIRECT_URL: '' }), /Wrong target/);
  assert.throws(() => settings({ ...fixture, KITSTAK_PUBLIC_ROLLBACK: '' }), /Approval/);
  assert.throws(() => settings(fixture, () => Buffer.from('wrong')), /Unexpected CA/);
});

test('pins the inverse and confines the approval to the rollback transaction', () => {
  assert.throws(() => inverse(() => 'BEGIN; COMMIT;'), /Inverse changed/);
  const sql = inverse();
  assert.match(sql, /^BEGIN;\nSET LOCAL kitstak\.allow_public_role_enabled_rollback = 'approved';/m);
  assert.match(sql, /COMMIT;\s*$/);
});
