/**
 * `Content-Disposition` for a name a person chose: a plain fallback, and the full name with its accents
 * and signs in `filename*` (RFC 5987). For names made in code, the quoted name alone is enough.
 *
 * It lives here because both the route answers (`@kitstak/auth/route-responses`) and the attached files
 * (`@kitstak/documents`) send it. Half of a surrogate pair (a name cut in the middle of an emoji) becomes
 * an underscore: `encodeURIComponent` would throw on it.
 */
export function contentDisposition(name: string, inline = false): string {
  const whole = name.replace(/[\uD800-\uDFFF]/gu, '_');
  const plain = whole.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(whole).replace(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}
