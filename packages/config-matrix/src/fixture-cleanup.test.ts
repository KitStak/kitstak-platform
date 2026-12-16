import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { deleteMatrixOrg, type MatrixOrg } from './fixtures';

const org: MatrixOrg = {
  orgId: 'org',
  userId: 'owner',
  name: 'Matrix fixtures',
  slug: 'matrix-fixtures-0123456789',
  userName: 'Matrix Owner',
  userEmail: 'matrix-fixtures-0123456789@example.test',
  warehouseSchema: null,
};
const removeOrg = ['delete from core.organization where id = $1', [org.orgId]];
const removeOwner = ['delete from core."user" where id = $1', [org.userId]];
const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });

function fixture() {
  const query = vi.fn().mockResolvedValue({ rowCount: 1 });
  return { query, cleanup: () => deleteMatrixOrg({ query } as unknown as pg.Pool, org) };
}

it('retries the organization delete on deadlock before removing the owner once', async () => {
  const { query, cleanup } = fixture();
  query.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(deadlock());
  await cleanup();
  expect(query.mock.calls).toEqual([removeOrg, removeOrg, removeOrg, removeOwner]);
});

it('propagates the third deadlock without removing the owner', async () => {
  const { query, cleanup } = fixture();
  const last = deadlock();
  query.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(last);
  await expect(cleanup()).rejects.toBe(last);
  expect(query.mock.calls).toEqual([removeOrg, removeOrg, removeOrg]);
});

it.each([
  Object.assign(new Error('serialization failure'), { code: '40001' }),
  new Error('deadlock detected'),
])('propagates other errors immediately (%s)', async (error) => {
  const { query, cleanup } = fixture();
  query.mockRejectedValueOnce(error);
  await expect(cleanup()).rejects.toBe(error);
  expect(query.mock.calls).toEqual([removeOrg]);
});

it('does not retry a deadlock deleting the owner', async () => {
  const { query, cleanup } = fixture();
  const error = deadlock();
  query.mockResolvedValueOnce({ rowCount: 1 }).mockRejectedValueOnce(error);
  await expect(cleanup()).rejects.toBe(error);
  expect(query.mock.calls).toEqual([removeOrg, removeOwner]);
});
