import { expect, it, vi } from 'vitest';
import { readerUrl, scopedRead } from './workspace-reader';

const { query, release, connect } = vi.hoisted(() => ({
  query: vi.fn(),
  release: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('./client-pg', () => ({ createPgPool: () => ({ connect }) }));
const address =
  'postgresql://ks_crm_list.umnaggtdhbchktjuqwef:fixture@aws-1-us-west-1.pooler.supabase.com:6543/postgres?sslmode=verify-full';
const env = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'preview/closure-dec14' };
const org = '00000000-0000-4000-8000-000000000001';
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
