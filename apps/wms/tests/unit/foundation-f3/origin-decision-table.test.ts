/**
 * The full decision table of the WMS same-origin check (`verifyOrigin`, `isSameOriginRequest`,
 * `requestHost`), one row per case. `defineRoute`, the tenancy routes and the forgot and reset
 * password routes all decide from it. These rows were pinned before the rule moved into
 * `@kitstak/auth/request-guards` and must pass unchanged after it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSafeMethod, isSameOriginRequest, requestHost, verifyOrigin } from '@/server/auth/origin';

const APP = 'http://localhost:3000';
const PORTAL = 'https://portal.kitstak.test';
const OK = { ok: true };
const REFUSED = { ok: false, reason: 'cross_origin' };

/** A request to the app with a `Host` header, as the Node server delivers it. */
function req(method: string, headers: Record<string, string> = {}, host: string | null = 'localhost:3000') {
  const all = new Headers(headers);
  if (host !== null) all.set('host', host);
  return new Request(`${APP}/api/x`, { method, headers: all });
}

/** A request shaped object whose URL cannot be parsed (a `Request` cannot hold one). */
function malformed(method: string, headers: Record<string, string> = {}): Request {
  return { method, url: 'not a url', headers: new Headers(headers) } as unknown as Request;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('WMS origin decision table', () => {
  it('safe methods pass whatever the headers say', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(verifyOrigin(req(method, { origin: 'https://evil.example' })), method).toEqual(OK);
      expect(verifyOrigin(req(method, { origin: 'null' })), method).toEqual(OK);
      expect(verifyOrigin(req(method, { 'sec-fetch-site': 'cross-site' })), method).toEqual(OK);
    }
    for (const method of ['get', 'Head', 'options']) expect(isSafeMethod(method), method).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'TRACE'])
      expect(isSafeMethod(method), method).toBe(false);
  });

  it('same origin passes for every write method', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
      expect(verifyOrigin(req(method, { origin: APP })), method).toEqual(OK);
  });

  it('a sibling app origin is refused: the WMS has no trusted origin list', () => {
    expect(verifyOrigin(req('POST', { origin: PORTAL }))).toEqual(REFUSED);
    expect(verifyOrigin(req('POST', { origin: PORTAL, 'sec-fetch-site': 'same-site' }))).toEqual(REFUSED);
  });

  it('a foreign origin is refused', () => {
    for (const origin of [
      'https://evil.example',
      'http://localhost:4000',
      'http://localhost',
      'http://localhost:3000.evil.example',
      'not a url',
    ])
      expect(verifyOrigin(req('POST', { origin })), origin).toEqual(REFUSED);
  });

  it('the origin is matched on host and port only, not on scheme', () => {
    expect(verifyOrigin(req('POST', { origin: 'https://localhost:3000' }))).toEqual(OK);
  });

  it('an opaque Origin: null is refused', () => {
    expect(verifyOrigin(req('POST', { origin: 'null' }))).toEqual(REFUSED);
    expect(verifyOrigin(req('POST', { origin: 'null', 'sec-fetch-site': 'same-origin' }))).toEqual(REFUSED);
  });

  it('no Origin: only Sec-Fetch-Site cross-site is refused', () => {
    expect(verifyOrigin(req('POST', { 'sec-fetch-site': 'cross-site' }))).toEqual(REFUSED);
    for (const site of ['same-origin', 'same-site', 'none', 'something-new'])
      expect(verifyOrigin(req('POST', { 'sec-fetch-site': site })), site).toEqual(OK);
  });

  it('no Origin and no Sec-Fetch-Site passes (server to server)', () => {
    expect(verifyOrigin(req('POST'))).toEqual(OK);
    expect(verifyOrigin(req('DELETE'))).toEqual(OK);
  });

  it('an empty Origin counts as no Origin', () => {
    expect(verifyOrigin(req('POST', { origin: '' }))).toEqual(OK);
    expect(verifyOrigin(req('POST', { origin: '', 'sec-fetch-site': 'cross-site' }))).toEqual(REFUSED);
  });

  it('Sec-Fetch-Site: cross-site is refused even with a same-origin Origin', () => {
    expect(verifyOrigin(req('PATCH', { origin: APP, 'sec-fetch-site': 'cross-site' }))).toEqual(REFUSED);
  });

  it('no other Sec-Fetch-Site value rescues a foreign Origin', () => {
    for (const site of ['same-origin', 'same-site', 'none'])
      expect(
        verifyOrigin(req('POST', { origin: 'https://evil.example', 'sec-fetch-site': site })),
        site,
      ).toEqual(REFUSED);
  });

  it('Referer is never read', () => {
    expect(verifyOrigin(req('POST', { referer: 'https://evil.example/page' }))).toEqual(OK);
    expect(verifyOrigin(req('POST', { origin: 'https://evil.example', referer: `${APP}/orders` }))).toEqual(
      REFUSED,
    );
  });

  it('the app host is the Host header, then the request URL', () => {
    expect(requestHost(req('POST'))).toBe('localhost:3000');
    expect(requestHost(req('POST', {}, 'wms.kitstak.test'))).toBe('wms.kitstak.test');
    expect(requestHost(req('POST', {}, null))).toBe('localhost:3000');
    expect(verifyOrigin(req('POST', { origin: 'https://wms.kitstak.test' }, 'wms.kitstak.test'))).toEqual(OK);
    expect(verifyOrigin(req('POST', { origin: APP }, 'wms.kitstak.test'))).toEqual(REFUSED);
    expect(verifyOrigin(req('POST', { origin: APP }, null))).toEqual(OK);
  });

  it('x-forwarded-host is ignored unless TRUST_PROXY=1', () => {
    vi.stubEnv('TRUST_PROXY', '');
    const forwarded = { 'x-forwarded-host': 'wms.kitstak.test, edge.internal' };
    expect(requestHost(req('POST', forwarded))).toBe('localhost:3000');
    expect(verifyOrigin(req('POST', { ...forwarded, origin: 'https://wms.kitstak.test' }))).toEqual(REFUSED);
    expect(verifyOrigin(req('POST', { ...forwarded, origin: APP }))).toEqual(OK);
  });

  it('with TRUST_PROXY=1 the first x-forwarded-host is the app host', () => {
    vi.stubEnv('TRUST_PROXY', '1');
    const forwarded = { 'x-forwarded-host': 'wms.kitstak.test, edge.internal' };
    expect(requestHost(req('POST', forwarded))).toBe('wms.kitstak.test');
    expect(verifyOrigin(req('POST', { ...forwarded, origin: 'https://wms.kitstak.test' }))).toEqual(OK);
    expect(verifyOrigin(req('POST', { ...forwarded, origin: APP }))).toEqual(REFUSED);
    expect(verifyOrigin(req('POST', { ...forwarded, origin: 'https://edge.internal' }))).toEqual(REFUSED);
    expect(requestHost(req('POST'))).toBe('localhost:3000');
  });

  it('a malformed request URL with no Host: refused with an Origin, passed without one', () => {
    expect(requestHost(malformed('POST'))).toBeNull();
    expect(verifyOrigin(malformed('POST', { origin: APP }))).toEqual(REFUSED);
    expect(verifyOrigin(malformed('POST'))).toEqual(OK);
    expect(verifyOrigin(malformed('POST', { 'sec-fetch-site': 'cross-site' }))).toEqual(REFUSED);
    expect(verifyOrigin(malformed('POST', { origin: APP, host: 'localhost:3000' }))).toEqual(OK);
  });

  it('isSameOriginRequest applies the same rule to any method (forgot and reset password)', () => {
    expect(isSameOriginRequest(req('GET', { origin: 'https://evil.example' }))).toBe(false);
    expect(isSameOriginRequest(req('GET', { 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(isSameOriginRequest(req('GET', { origin: APP }))).toBe(true);
    expect(isSameOriginRequest(req('POST', { origin: PORTAL }))).toBe(false);
    expect(isSameOriginRequest(req('POST', { origin: 'null' }))).toBe(false);
    expect(isSameOriginRequest(req('POST', { 'sec-fetch-site': 'same-site' }))).toBe(true);
    expect(isSameOriginRequest(req('POST'))).toBe(true);
  });
});
