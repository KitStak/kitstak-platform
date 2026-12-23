import { describe, expect, it } from 'vitest';
import type { AppDb } from '@/server/api/db';
import { coreAssignments } from './viewer';

const WHO = { orgId: '00000000-0000-4000-8000-000000000001', userId: '00000000-0000-4000-8000-000000000002' };
const dbReturning = (result: unknown) => ({ execute: async () => result }) as unknown as AppDb;

describe('coreAssignments', () => {
  // postgres-js answers a raw query with an array of rows, PGlite with `{ rows }`. Production runs the first.
  it.each([
    ['an array of rows', [{ role: 'admin' }]],
    ['a rows object', { rows: [{ role: 'admin' }] }],
  ])('reads the Core role from %s', async (_shape, result) => {
    const roles = await coreAssignments(dbReturning(result), WHO);
    expect(roles.map((role) => role.app)).toEqual(['core']);
  });

  it.each([
    ['an empty array', []],
    ['an empty rows object', { rows: [] }],
  ])('grants nothing with no membership (%s)', async (_shape, result) => {
    expect(await coreAssignments(dbReturning(result), WHO)).toEqual([]);
  });
});
