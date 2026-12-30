import { describe, expect, it } from 'vitest';
import {
  csvResponse,
  fileResponse,
  safeFileName,
  successBody,
  underscoredFileName,
  underscoredFileNameWithSpaces,
  withMeta,
} from './route-responses';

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

describe('the Crew file name rules', () => {
  it('turn each unsafe character into one underscore, with no fallback name', () => {
    expect(underscoredFileName('time cards (May).csv')).toBe('time_cards__May_.csv');
    expect(underscoredFileNameWithSpaces('card (Ada).pdf')).toBe('card _Ada_.pdf');
    expect(underscoredFileName('')).toBe('');
  });

  it('never let a name close the quotes or start a header, and neither does the default rule', () => {
    for (const rule of [safeFileName, underscoredFileName, underscoredFileNameWithSpaces]) {
      expect(rule('a"; filename="evil.exe\r\nSet-Cookie: a=b\\')).toMatch(/^[A-Za-z0-9._ -]+$/);
    }
  });
});

describe('fileResponse', () => {
  const file = { fileName: 'card (Ada).pdf', contentType: 'application/pdf', body: new Uint8Array([37, 80]) };
  const FIXED = {
    'content-type': 'application/pdf',
    'content-disposition': 'attachment; filename="card-Ada-.pdf"',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  const bytesOf = async (response: Response) => [...new Uint8Array(await response.arrayBuffer())];

  it('answers an attachment that is never cached or sniffed, and inline only when the file says so', () => {
    const response = fileResponse(file);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual(FIXED);
    expect(fileResponse({ ...file, inline: true }).headers.get('content-disposition')).toBe(
      'inline; filename="card-Ada-.pdf"',
    );
  });

  it('sends a part of a buffer, text and a stream as they are', async () => {
    const part = new Uint8Array([9, 37, 80, 9]).subarray(1, 3);
    expect(await bytesOf(fileResponse({ ...file, body: part }))).toEqual([37, 80]);
    expect(await bytesOf(fileResponse({ ...file, body: '\u20ac' }))).toEqual([0xe2, 0x82, 0xac]);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    expect(await bytesOf(fileResponse({ ...file, body }))).toEqual([1, 2, 3]);
  });

  it('takes the file name rule and the extra headers of the app', () => {
    const response = fileResponse(file, {
      fileName: underscoredFileName,
      headers: { 'Cache-Control': 'private', 'X-Robots-Tag': 'noindex' },
    });
    expect(Object.fromEntries(response.headers)).toEqual({
      ...FIXED,
      'content-disposition': 'attachment; filename="card__Ada_.pdf"',
      'cache-control': 'private',
      'x-robots-tag': 'noindex',
    });
  });
});

describe('csvResponse options', () => {
  it('leave the byte order mark out and use another file name rule', async () => {
    const response = csvResponse('time cards.csv', 'a,b', { bom: false, fileName: underscoredFileName });
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="time_cards.csv"');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([97, 44, 98]);
  });
});

describe('a file that keeps the name a person wrote', () => {
  const file = { contentType: 'text/csv; charset=utf-8', body: 'a' };
  const disposition = (fileName: string, inline?: boolean) =>
    fileResponse({ ...file, fileName, inline }, { keepName: true }).headers.get('content-disposition');

  it('sends a plain fallback and the full name', () => {
    expect(disposition("Ünit (A) l'été.csv")).toBe(
      `attachment; filename="_nit (A) l'_t_.csv"; filename*=UTF-8''%C3%9Cnit%20%28A%29%20l%27%C3%A9t%C3%A9.csv`,
    );
    expect(disposition('plain.csv', true)).toBe(`inline; filename="plain.csv"; filename*=UTF-8''plain.csv`);
  });

  it('never lets a name close the quotes, start a header or stop the download', () => {
    expect(disposition('a"; x="b\\\r\nSet-Cookie: c\uD800.csv')).toBe(
      `attachment; filename="a_; x=_b___Set-Cookie: c_.csv"; filename*=UTF-8''a%22%3B%20x%3D%22b%5C%0D%0ASet-Cookie%3A%20c_.csv`,
    );
  });
});
