import { describe, expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { bestFirst, errorTag, matchesQuery } from './context';

const dialect = new PgDialect();
const render = (fragment: ReturnType<typeof sql>) => dialect.sqlToQuery(fragment);

describe('matchesQuery', () => {
  test('asks for every word, in any one of the columns, as bound values', () => {
    const { sql: text, params } = render(matchesQuery('mahco foods', [sql`c.name`, sql`c.code`]));

    expect(text).toBe('((c.name ilike $1 or c.code ilike $2) and (c.name ilike $3 or c.code ilike $4))');
    expect(params).toEqual(['%mahco%', '%mahco%', '%foods%', '%foods%']);
  });

  test('keeps what a person typed out of the SQL text, wildcards included', () => {
    const { sql: text, params } = render(matchesQuery(`50%_off'; drop table x`, [sql`c.name`]));

    expect(text).not.toContain('drop');
    expect(params[0]).toBe("%50\\%\\_off';%");
  });

  test('reads at most six words, however many are typed', () => {
    const { params } = render(matchesQuery('a b c d e f g h i j', [sql`c.name`]));

    expect(params).toHaveLength(6);
  });
});

describe('bestFirst', () => {
  test('sorts the exact name first, then names that start with what was typed', () => {
    const { sql: text, params } = render(bestFirst('Co_Pack', sql`c.name`));

    expect(text).toBe('(lower(c.name) = $1) desc nulls last, (c.name ilike $2) desc nulls last');
    expect(params).toEqual(['co_pack', 'Co\\_Pack%']);
  });
});

describe('errorTag', () => {
  test('names the error and the database code, and nothing a person typed', () => {
    const error = Object.assign(new Error('Failed query: select 1\nparams: %mahco foods%'), {
      cause: { code: '57014' },
    });

    const tag = errorTag(error);

    expect(tag).toBe('Error 57014');
    expect(tag).not.toContain('mahco');
  });

  test('says so when the thing thrown is not an error', () => {
    expect(errorTag('mahco')).toBe('unknown error');
  });
});
