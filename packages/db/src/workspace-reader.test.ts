import { expect, it, vi } from 'vitest';
import { readerUrl, scopedRead, personalUrl, scopedPersonal } from './workspace-reader';
import { createPgPool } from './client-pg';
import { previewRoot } from './preview-root';
import { X509Certificate } from 'node:crypto';

const { query, release, connect } = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('./client-pg', () => ({ createPgPool: vi.fn(() => ({ connect })) }));
const address =
  'postgresql://ks_crm_list.umnaggtdhbchktjuqwef:fixture@aws-1-us-west-1.pooler.supabase.com:6543/postgres?sslmode=verify-full';
const env = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'preview/closure-dec14' };
const org = '00000000-0000-4000-8000-000000000001';
const actor = '00000000-0000-4000-8000-000000000002';
const personal = address.replace('_list', '_personal');
it('requires distinct personal and directory roles on guarded Preview', () => {
  const branch = { ...env, VERCEL_GIT_COMMIT_REF: 'preview/guarded-workflows' };
  expect(() => readerUrl('crm', branch)).toThrow();
  expect(() => personalUrl('crm', branch)).toThrow();
  expect(() => personalUrl('crm', { ...branch, PERSONAL_WORKSPACE_URL: address })).toThrow();
  expect(() => readerUrl('crm', { ...branch, WORKSPACE_READER_URL: personal })).toThrow();
  expect(personalUrl('crm', { ...branch, PERSONAL_WORKSPACE_URL: personal })).toBe(personal);
  expect(
    personalUrl('crm', { ...branch, VERCEL_ENV: 'production', PERSONAL_WORKSPACE_URL: personal }),
  ).toBeNull();
  expect(() => scopedPersonal('crm', org, '', personal, vi.fn())).toThrow('Missing actor');
});
it('pins the app, branch requirement, database, transport and project', () => {
  expect(readerUrl('crm', { ...env, VERCEL_ENV: 'production', WORKSPACE_READER_URL: address })).toBeNull();
  expect(readerUrl('crm', { ...env, WORKSPACE_READER_URL: address })).toBe(address);
  for (const value of [
    undefined,
    '',
    address.replace('ks_crm_list', 'postgres'),
    address.replace('6543', '5432'),
    address.replace('verify-full', 'disable'),
    address.replace('umnagg', 'other'),
    address + '&host=example.com',
  ]) {
    expect(() => readerUrl('crm', { ...env, WORKSPACE_READER_URL: value })).toThrow();
  }
  expect(() => readerUrl('pm', { ...env, WORKSPACE_READER_URL: address })).toThrow();
});
it('rejects missing scope before connecting', async () => {
  await expect(scopedRead('crm', '', address, vi.fn())).rejects.toThrow('Missing workspace');
  expect(connect).not.toHaveBeenCalled();
});
it('stops on a failed preflight and discards the connection', async () => {
  connect.mockResolvedValue({ query, release });
  query.mockResolvedValue({ rows: [{ safe: false }] });
  const read = vi.fn();
  await expect(scopedRead('crm', org, address, read)).rejects.toThrow('Unsafe');
  expect(read).not.toHaveBeenCalled();
  expect(createPgPool).toHaveBeenCalledWith(
    address.split('?')[0],
    expect.objectContaining({ trustedCa: previewRoot }),
  );
  expect(new X509Certificate(previewRoot).fingerprint256).toBe(
    '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA',
  );
  expect(query).toHaveBeenLastCalledWith('rollback');
  expect(release).toHaveBeenLastCalledWith(true);
});
it('sets scope locally and returns only a committed read', async () => {
  connect.mockResolvedValue({ query, release });
  query.mockResolvedValue({ rows: [{ safe: true }] });
  expect(await scopedRead('crm', org, address, async () => 42)).toBe(42);
  expect(query).toHaveBeenCalledWith('select set_config($1,$2,true)', ['crm.org_id', org]);
  expect(query).toHaveBeenLastCalledWith('commit');
  expect(release).toHaveBeenLastCalledWith(false);
});
it('rejects a second pool or organization inside a personal transaction', async () => {
  connect.mockResolvedValue({ query, release });
  query.mockResolvedValue({ rows: [{ safe: true }] });
  await scopedPersonal('crm', org, actor, personal, async () => {
    await expect(scopedRead('crm', actor, address, vi.fn())).rejects.toThrow('current workspace');
    await expect(scopedPersonal('crm', org, actor, personal, vi.fn())).rejects.toThrow('current workspace');
  });
  await expect(scopedRead('crm', org, address.replace('umnagg', 'other'), vi.fn())).rejects.toThrow(
    'Invalid',
  );
});
it('keeps guarded Projects reads read-only and binds the requesting user before the query', async () => {
  const directory = address.replace('crm_list', 'pm_directory');
  const read = vi.fn(async () => {
    expect(query).toHaveBeenLastCalledWith('select set_config($1,$2,true)', ['pm.actor_id', actor]);
    return 3;
  });
  await expect(scopedRead('pm', org, directory, read)).rejects.toThrow('Missing directory actor');
  await expect(scopedRead('pm', org, directory, read, 'bad')).rejects.toThrow('Missing directory actor');
  expect(read).not.toHaveBeenCalled();
  connect.mockResolvedValue({ query, release });
  query.mockClear().mockResolvedValue({ rows: [{ safe: true }] });
  await expect(scopedRead('pm', org, directory, read, actor)).resolves.toBe(3);
  expect(query).toHaveBeenNthCalledWith(1, 'begin read only');
  expect(query.mock.calls[1]?.[1]).toEqual([
    'ks_pm_directory',
    expect.arrayContaining(['pm.favorites', 'pm.spaces']),
    [],
    'pm_app',
    true,
  ]);
  expect(query).toHaveBeenLastCalledWith('commit');
});

it('binds both identities before personal work and discards a failed write', async () => {
  connect.mockResolvedValue({ query, release });
  query.mockResolvedValue({ rows: [{ safe: true }] });
  await expect(
    scopedPersonal('crm', org, actor, personal, async () => {
      expect(query).toHaveBeenCalledWith('select set_config($1,$2,true)', ['crm.org_id', org]);
      expect(query).toHaveBeenLastCalledWith('select set_config($1,$2,true)', ['crm.actor_id', actor]);
      throw new Error('write failed');
    }),
  ).rejects.toThrow('write failed');
  expect(query).toHaveBeenLastCalledWith('rollback');
  expect(release).toHaveBeenLastCalledWith(true);
});
