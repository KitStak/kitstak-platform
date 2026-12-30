import { describe, expect, it } from 'vitest';
import { contentDisposition } from './content-disposition';

describe('contentDisposition', () => {
  it('sends a plain fallback and the full name', () => {
    expect(contentDisposition("Café (draft) 'A'.pdf")).toBe(
      "attachment; filename=\"Caf_ (draft) 'A'.pdf\"; filename*=UTF-8''Caf%C3%A9%20%28draft%29%20%27A%27.pdf",
    );
    expect(contentDisposition('a.pdf', true)).toMatch(/^inline; /);
  });

  it('keeps a quote, a backslash and a line break out of the header', () => {
    const value = contentDisposition('a"b\\c\r\nSet-Cookie: x=1.pdf');
    expect(value).toContain('filename="a_b_c__Set-Cookie: x=1.pdf"');
    expect(() => new Headers({ 'content-disposition': value })).not.toThrow();
  });

  it('answers a name cut in the middle of an emoji instead of failing', () => {
    expect(contentDisposition('box \uD83D.pdf')).toBe(
      'attachment; filename="box _.pdf"; filename*=UTF-8\'\'box%20_.pdf',
    );
    expect(contentDisposition('box 📦.pdf')).toContain("filename*=UTF-8''box%20%F0%9F%93%A6.pdf");
  });
});
