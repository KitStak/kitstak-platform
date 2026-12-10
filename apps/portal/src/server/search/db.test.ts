import { describe, expect, test, vi } from 'vitest';
import type { KitstakPgDatabase } from '@kitstak/db/client-pg';
import type { SearchResult } from '@/lib/search/types';
import type { SearchContext, SearchSource } from './context';

vi.mock('server-only', () => ({}));
vi.mock('@/server/env', () => ({ env: { DATABASE_URL: 'postgres://unused' } }));

const { SEARCH_POOL_MAX, SEARCH_STATEMENT_TIMEOUT_MS, timeLimited } = await import('./db');
const { MODULES } = await import('@kitstak/entitlements');

/** A stand in for the pool: records what the transaction was asked to do. */
function fakeDb() {
  const statements: unknown[] = [];
  const tx = { execute: vi.fn(async (statement: unknown) => void statements.push(statement)) };
  const transaction = vi.fn(async (run: (t: typeof tx) => Promise<unknown>, config?: unknown) => {
    void config;
    return run(tx);
  });
  return { db: { transaction } as unknown as KitstakPgDatabase, tx, transaction, statements };
}

const ctx = { query: 'mahco', db: 'the pool' } as unknown as SearchContext;
const rows: SearchResult[] = [
  { id: '1', app: 'pulse', kind: 'customer', title: 'Mahco', subtitle: null, href: 'https://pulse.test/1' },
];

describe('timeLimited', () => {
  test('sets the time limit before the app reads anything', async () => {
    const { db, tx, statements } = fakeDb();
    const source = vi.fn<SearchSource>(async () => {
      expect(tx.execute).toHaveBeenCalledOnce();
      return rows;
    });

    await timeLimited(db, source)(ctx);

    expect(JSON.stringify(statements[0])).toContain(
      `set local statement_timeout = ${SEARCH_STATEMENT_TIMEOUT_MS}`,
    );
    expect(source).toHaveBeenCalledOnce();
  });

  test('hands the app the transaction, not the pool, and returns its rows', async () => {
    const { db, tx } = fakeDb();
    const source = vi.fn<SearchSource>(async (c) => {
      await c.db.execute('select 1' as never);
      return rows;
    });

    const out = await timeLimited(db, source)(ctx);

    expect(out).toBe(rows);
    expect(source.mock.calls[0]?.[0]).toMatchObject({ query: 'mahco' });
    expect(source.mock.calls[0]?.[0].db).not.toBe('the pool');
    expect(tx.execute).toHaveBeenLastCalledWith('select 1');
  });

  test('opens a transaction that only reads', async () => {
    const { db, transaction } = fakeDb();

    await timeLimited(db, async () => rows)(ctx);

    expect(transaction.mock.calls[0]?.[1]).toEqual({ accessMode: 'read only' });
  });

  test('runs the statements an app starts together one at a time', async () => {
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const tx = {
      execute: vi.fn(async (statement: unknown) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((done) => setTimeout(done, 5));
        order.push(String(statement));
        running -= 1;
        return statement;
      }),
    };
    const db = {
      transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as KitstakPgDatabase;
    const source: SearchSource = async (c) => {
      const answers = await Promise.all(['a', 'b', 'c'].map((name) => c.db.execute(name as never)));
      expect(answers).toEqual(['a', 'b', 'c']);
      return rows;
    };

    await timeLimited(db, source)(ctx);

    expect(most).toBe(1);
    expect(order.slice(1)).toEqual(['a', 'b', 'c']);
  });

  test('still runs the next statement after one fails', async () => {
    const tx = {
      execute: vi.fn(async (statement: unknown) => {
        if (statement === 'bad') throw new Error('bad statement');
        return statement;
      }),
    };
    const db = {
      transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    } as unknown as KitstakPgDatabase;
    const source: SearchSource = async (c) => {
      const settled = await Promise.allSettled(['bad', 'good'].map((name) => c.db.execute(name as never)));
      expect(settled.map((s) => s.status)).toEqual(['rejected', 'fulfilled']);
      return rows;
    };

    await expect(timeLimited(db, source)(ctx)).resolves.toBe(rows);
  });

  test('passes a failure on, so the app is reported as failed', async () => {
    const { db } = fakeDb();
    const boom = new Error('canceling statement due to statement timeout');

    await expect(
      timeLimited(db, async () => {
        throw boom;
      })(ctx),
    ).rejects.toBe(boom);
  });
});

describe('SEARCH_POOL_MAX', () => {
  test('gives every app its own connection, so none waits for another', () => {
    expect(SEARCH_POOL_MAX).toBeGreaterThanOrEqual(MODULES.length);
  });
});
