import { expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('./db', () => ({ db: { execute } }));
import { getSearchHintNames } from './search-hints';
it('never fetches hidden hints and checks Pulse independently of the directory', async () => {
  expect(await getSearchHintNames('org', { pulse: false, directory: false })).toEqual({ customers: [] });
  expect(execute).not.toHaveBeenCalled();
  const dialect = new PgDialect();
  for (const pulse of [false, true]) {
    execute.mockResolvedValueOnce({ rows: [{ pulse_clients: true }] }).mockResolvedValueOnce({ rows: [] });
    await getSearchHintNames('org', { pulse, directory: !pulse });
    const query = dialect.sqlToQuery(execute.mock.calls.at(-1)?.[0]);
    expect(query.params[0]).toBe(!pulse);
    expect(query.sql.includes('from pulse.clients')).toBe(pulse);
  }
});
