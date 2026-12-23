/** The sentence a failed PDF or ZPL preview shows. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchText, PdfError } from '@/components/admin/printouts/pdf-fetch';

const failWith = async (status: number, body: string): Promise<unknown> => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  );
  return fetchText('/api/printouts/preview', {}).catch((error: unknown) => error);
};

describe('a failed preview', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'the contract',
      JSON.stringify({ success: false, error: { code: 'VALIDATION', message: 'Add a field.' } }),
    ],
    ['the older plain string', JSON.stringify({ success: false, error: 'Add a field.' })],
  ])("shows the server's sentence from %s", async (_name, body) => {
    const error = await failWith(400, body);
    expect(error).toBeInstanceOf(PdfError);
    expect((error as PdfError).message).toBe('Add a field.');
  });

  it.each([
    ['an HTML page', '<html></html>'],
    ['an empty body', ''],
    ['JSON null', 'null'],
    ['a body with no error', '{}'],
  ])('shows the status for %s', async (_name, body) => {
    expect(((await failWith(502, body)) as PdfError).message).toBe('Preview failed (502)');
  });
});
