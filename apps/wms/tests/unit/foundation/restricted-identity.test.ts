import { afterEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { identityStatement } from '@/server/auth/identity-store';
import { identityManagedHere } from '@/server/auth/credentials';

const dialect = new PgDialect();
const login = 'postgres://kitstak_wms@localhost/test';
const userId = 'b592a870-4069-4fe4-b014-cce2157721bb';
afterEach(() => vi.unstubAllEnvs());

describe('warehouse credentials', () => {
  it('switches only the current transaction and restores its warehouse role', async () => {
    vi.stubEnv('DATABASE_URL', login);
    const statements: string[] = [];
    const tx = {
      execute: async (query: SQL) => {
        statements.push(dialect.sqlToQuery(query).sql);
      },
    } as unknown as AppDb;
    const db = { transaction: async (work: (db: AppDb) => Promise<void>) => work(tx) } as unknown as AppDb;
    await identityStatement(db, async (identity) => {
      expect(identity).toBe(tx);
      statements.push('identity');
    });
    expect(statements).toEqual(['SET LOCAL ROLE kitstak_auth', 'identity', 'SET LOCAL ROLE NONE']);
  });

  it.each([true, false, undefined])(
    'requires an explicit answer from the membership guard (%s)',
    async (shared) => {
      vi.stubEnv('DATABASE_URL', login);
      const db = {
        execute: async (query: SQL) => {
          const compiled = dialect.sqlToQuery(query);
          expect(compiled.sql).toContain('core.wms_identity_shared($1::uuid)');
          expect(compiled.params).toEqual([userId]);
          return shared === undefined ? [] : [{ shared }];
        },
      } as unknown as AppDb;
      expect(await identityManagedHere(db, userId)).toBe(shared === false);
    },
  );
});
