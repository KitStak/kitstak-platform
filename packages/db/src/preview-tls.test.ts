import { expect, it } from 'vitest';
import pg from 'pg';
import { X509Certificate } from 'node:crypto';
import { previewConnection } from './preview-tls';
import { previewRoot } from './preview-root';

const release = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'codex/isolated-release-workers',
};
const host = 'aws-0-us-west-1.pooler.supabase.com';
const uri = (app: string, port = 6543) =>
  `postgresql://kitstak_${app}.dhwlwxnqvqxmeaggjogy:fixture@${host}:${port}/postgres?sslmode=verify-full`;

it('pins the CA and host without forwarding sslmode or libpq options to either driver', () => {
  expect(new X509Certificate(previewRoot).ca).toBe(true);
  for (const app of ['portal', 'projects', 'pulse', 'crew', 'crm', 'ledger', 'wms'] as const) {
    const transport = previewConnection(release, uri(app) + '&uselibpqcompat=true', app);
    expect(new URL(transport.connectionString).search).toBe('');
    expect(transport.ssl).toEqual({ ca: previewRoot, servername: host, rejectUnauthorized: true });
    // pg parses connectionString after receiving explicit options. Never open a socket here.
    const client = new pg.Client(transport);
    expect(client.ssl).toMatchObject({ ca: previewRoot, rejectUnauthorized: true, servername: host });
    expect(client.host).toBe(host);
    expect(client.port).toBe(6543);
  }
});

it('restricts the session endpoint to the dedicated CRM listener', () => {
  const value = uri('crm', 5432);
  expect(previewConnection(release, value, 'crm', 'listener').ssl?.servername).toBe(host);
  expect(() => previewConnection(release, value, 'crm')).toThrow('Invalid isolated');
  expect(() => previewConnection(release, uri('crm'), 'crm', 'listener')).toThrow('Invalid isolated');
  expect(() => previewConnection(release, uri('wms', 5432), 'wms', 'listener')).toThrow('Invalid isolated');
});

it('refuses misrouted credentials and parameter overrides without echoing input', () => {
  const base = uri('crm');
  for (const value of [
    uri('portal'),
    base.replace('dhwlwxnqvqxmeaggjogy', 'umnaggtdhbchktjuqwef'),
    base.replace(host, host + '.invalid'),
    base.replace('verify-full', 'disable'),
    base + '&host=other',
    base + '&sslmode=disable',
    base + '#fragment',
    'fixture',
  ]) {
    expect(() => previewConnection(release, value, 'crm')).toThrow(
      /^Invalid isolated Preview database destination$/,
    );
  }
});

it('leaves production, shared Preview, and local connection handling untouched', () => {
  for (const other of [
    {},
    { ...release, VERCEL_ENV: 'production' },
    { ...release, VERCEL_GIT_COMMIT_REF: 'other' },
  ]) {
    expect(previewConnection(other, uri('crm'), 'crm')).toEqual({ connectionString: uri('crm') });
  }
});
