// node --test deploy/preview-db.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PREVIEW_REF, PRODUCTION_REF, checkPreviewDatabaseUrl } from './preview-db.mjs';

const HOST = 'aws-1-us-west-1.pooler.supabase.com';
const session = (ref, port = 5432, password = 'pw') =>
  `postgres://postgres.${ref}:${password}@${HOST}:${port}/postgres`;

describe('checkPreviewDatabaseUrl', () => {
  it('accepts the session pooler of the preview project', () => {
    assert.deepEqual(checkPreviewDatabaseUrl(session(PREVIEW_REF)), { ok: true, password: 'pw' });
  });

  it('accepts the postgresql:// scheme', () => {
    const url = session(PREVIEW_REF).replace('postgres://', 'postgresql://');
    assert.equal(checkPreviewDatabaseUrl(url).ok, true);
  });

  it('refuses a missing address', () => {
    assert.equal(checkPreviewDatabaseUrl(undefined).ok, false);
    assert.equal(checkPreviewDatabaseUrl('').ok, false);
  });

  it('refuses the production project wherever it appears', () => {
    for (const url of [
      session(PRODUCTION_REF),
      `postgres://postgres.${PREVIEW_REF}:pw@${HOST}:5432/postgres?note=${PRODUCTION_REF}`,
      `postgres://postgres:pw@db.${PRODUCTION_REF}.supabase.co:5432/postgres`,
    ]) {
      const result = checkPreviewDatabaseUrl(url);
      assert.equal(result.ok, false, url);
      assert.match(result.reason, /production/);
    }
  });

  it('refuses any other project or a plain postgres user', () => {
    assert.equal(checkPreviewDatabaseUrl(session('zmnvwhqjahwidprnjxrq')).ok, false);
    assert.equal(
      checkPreviewDatabaseUrl(`postgres://postgres:pw@db.${PREVIEW_REF}.supabase.co:5432/postgres`).ok,
      false,
    );
  });

  it('refuses the transaction pooler', () => {
    const result = checkPreviewDatabaseUrl(session(PREVIEW_REF, 6543));
    assert.equal(result.ok, false);
    assert.match(result.reason, /5432/);
  });

  it('refuses an address with no password or a bad scheme', () => {
    assert.equal(
      checkPreviewDatabaseUrl(`postgres://postgres.${PREVIEW_REF}@${HOST}:5432/postgres`).ok,
      false,
    );
    assert.equal(checkPreviewDatabaseUrl(session(PREVIEW_REF).replace('postgres:', 'http:')).ok, false);
    assert.equal(checkPreviewDatabaseUrl('not a url').ok, false);
  });

  it('refuses another host, also one that names the preview project', () => {
    for (const host of ['example.com', `db.${PREVIEW_REF}.supabase.co`, `${HOST}.example.com`]) {
      const url = `postgres://postgres.${PREVIEW_REF}:pw@${host}:5432/postgres`;
      const result = checkPreviewDatabaseUrl(url);
      assert.equal(result.ok, false, url);
      assert.match(result.reason, /pooler host/);
    }
  });

  it('refuses query parameters that libpq would use to change the target', () => {
    for (const query of [
      '?user=postgres.zmnvwhqjahwidprnjxrq',
      '?host=example.com',
      '?hostaddr=10.0.0.1',
      '?dbname=other',
      '?port=6543',
      '?sslmode=require',
      '?',
      '#x',
    ]) {
      const result = checkPreviewDatabaseUrl(`${session(PREVIEW_REF)}${query}`);
      assert.equal(result.ok, false, query);
    }
  });

  it('refuses another database or a second host', () => {
    assert.equal(
      checkPreviewDatabaseUrl(`postgres://postgres.${PREVIEW_REF}:pw@${HOST}:5432/other`).ok,
      false,
    );
    assert.equal(
      checkPreviewDatabaseUrl(`postgres://postgres.${PREVIEW_REF}:pw@${HOST}:5432,example.com:5432/postgres`)
        .ok,
      false,
    );
  });

  it('never puts the password in a reason', () => {
    const result = checkPreviewDatabaseUrl(session(PREVIEW_REF, 6543, 'S3cret-value'));
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.reason, /S3cret-value/);
  });
});
