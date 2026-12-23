import { describe, expect, it } from 'vitest';
import { csvResponse, safeFileName, successBody, withMeta } from './route-responses';

describe('successBody', () => {
  it('puts meta next to data, and only for a withMeta answer', () => {
    expect(successBody(withMeta([1, 2], { total: 9 }))).toEqual({ data: [1, 2], meta: { total: 9 } });
    expect(successBody(withMeta(undefined, { total: 0 }))).toEqual({ data: null, meta: { total: 0 } });
    expect(successBody([1])).toEqual({ data: [1] });
    expect(successBody(undefined)).toEqual({ data: null });
    expect(successBody(0)).toEqual({ data: 0 });
  });

  it('cannot be faked by data that only looks like a withMeta answer', () => {
    const lookalike = { data: 'x', meta: { total: 1 } };
    expect(successBody(lookalike)).toEqual({ data: lookalike });
    expect(JSON.stringify(withMeta('x', { total: 1 }))).toBe('{"data":"x"}');
  });
});

describe('safeFileName', () => {
  it('keeps only letters, digits, dot, dash and underscore', () => {
    expect(safeFileName('Aging (May) 2026.csv')).toBe('Aging-May-2026.csv');
    expect(safeFileName('a"; filename="evil.exe')).toBe('a-filename-evil.exe');
    expect(safeFileName('x\r\nSet-Cookie: a=b')).toBe('x-Set-Cookie-a-b');
    expect(safeFileName('')).toBe('export.csv');
    expect(safeFileName('///')).toBe('export.csv');
  });
});

describe('csvResponse', () => {
  it('sends an attachment that is never cached or sniffed, with one byte order mark', async () => {
    const response = csvResponse('jobs.csv', 'a,b');
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="jobs.csv"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const bytes = [...new Uint8Array(await response.arrayBuffer())];
    expect(bytes.slice(0, 3)).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes).toHaveLength(6);
    const again = [...new Uint8Array(await csvResponse('jobs.csv', '\uFEFFa,b').arrayBuffer())];
    expect(again).toEqual(bytes);
  });
});
