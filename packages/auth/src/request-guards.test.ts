import { describe, expect, it } from 'vitest';
import {
  boolParam,
  jsonReader,
  corsHeaders,
  isAllowedOrigin,
  isAllowedWriteOrigin,
  isSafeMethod,
  originDecision,
  sendsJson,
  writeOriginDecision,
  type OriginRequest,
} from './request-guards';

it('preserves valid JSON and translates malformed input to the local validation error', async () => {
  class Invalid extends Error {}
  const read = jsonReader((message) => new Invalid(message));
  const post = (body: string) => new Request('https://app.test', { method: 'POST', body });
  expect(await read(post('false'))).toBe(false);
  await expect(read(post('private'))).rejects.toThrow(new Invalid('The request body must be valid JSON.'));
  expect([null, '', 'TRUE', '1', 'true', '0'].map((v) => boolParam(v, true))).toEqual([
    true,
    false,
    false,
    true,
    true,
    false,
  ]);
});

const APP = 'https://pulse.kitstak.test';
const PORTAL = 'https://portal.kitstak.test';
const trusted = () => [PORTAL];
const unreadable = (): string[] => {
  throw new Error('NEXT_PUBLIC_PORTAL_URL is missing');
};

function request(method: string, headers: Record<string, string> = {}): Request {
  return new Request(`${APP}/api/v1/things`, { method, headers });
}

describe('isSafeMethod', () => {
  it('treats only GET, HEAD and OPTIONS as safe, in any case', () => {
    for (const method of ['GET', 'head', 'Options']) expect(isSafeMethod(method)).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(isSafeMethod(method)).toBe(false);
  });
});

describe('isAllowedOrigin', () => {
  it('allows the app itself and a trusted origin', () => {
    expect(isAllowedOrigin(request('POST', { origin: APP }), trusted)).toBe(true);
    expect(isAllowedOrigin(request('POST', { origin: PORTAL }), trusted)).toBe(true);
  });

  it('refuses any other origin, an opaque null origin and a look-alike', () => {
    for (const origin of ['https://evil.test', 'null', `${APP}.evil.test`, 'http://pulse.kitstak.test'])
      expect(isAllowedOrigin(request('POST', { origin }), trusted), origin).toBe(false);
  });

  it('refuses a trusted sibling when the route leaves trusted out', () => {
    expect(isAllowedOrigin(request('POST', { origin: PORTAL }))).toBe(false);
    expect(isAllowedOrigin(request('POST', { origin: APP }))).toBe(true);
  });

  it('treats unreadable trusted origins as none, never as all', () => {
    expect(isAllowedOrigin(request('POST', { origin: PORTAL }), unreadable)).toBe(false);
    expect(isAllowedOrigin(request('POST', { origin: APP }), unreadable)).toBe(true);
  });

  it('without an Origin, refuses only what the browser marks cross-site', () => {
    expect(isAllowedOrigin(request('POST', { 'sec-fetch-site': 'cross-site' }), trusted)).toBe(false);
    for (const site of ['same-origin', 'same-site', 'none'])
      expect(isAllowedOrigin(request('POST', { 'sec-fetch-site': site }), trusted), site).toBe(true);
    expect(isAllowedOrigin(request('POST'), trusted)).toBe(true);
  });

  it('checks the origin whatever the method', () => {
    expect(isAllowedOrigin(request('GET', { origin: 'https://evil.test' }), trusted)).toBe(false);
  });
});

describe('isAllowedOrigin decision table, the rows the cases above leave out', () => {
  it('when Origin is present it decides alone; Sec-Fetch-Site is not read', () => {
    expect(isAllowedOrigin(request('POST', { origin: APP, 'sec-fetch-site': 'cross-site' }), trusted)).toBe(
      true,
    );
    expect(
      isAllowedOrigin(request('POST', { origin: PORTAL, 'sec-fetch-site': 'cross-site' }), trusted),
    ).toBe(true);
    expect(
      isAllowedOrigin(
        request('POST', { origin: 'https://evil.test', 'sec-fetch-site': 'same-origin' }),
        trusted,
      ),
    ).toBe(false);
  });

  it('without an Origin, an unknown Sec-Fetch-Site value passes', () => {
    expect(isAllowedOrigin(request('POST', { 'sec-fetch-site': 'something-new' }), trusted)).toBe(true);
  });

  it('an empty Origin counts as no Origin', () => {
    expect(isAllowedOrigin(request('POST', { origin: '' }), trusted)).toBe(true);
    expect(isAllowedOrigin(request('POST', { origin: '', 'sec-fetch-site': 'cross-site' }), trusted)).toBe(
      false,
    );
  });

  it('Referer is never read', () => {
    expect(isAllowedOrigin(request('POST', { referer: 'https://evil.test/page' }), trusted)).toBe(true);
    expect(
      isAllowedOrigin(request('POST', { origin: 'https://evil.test', referer: `${APP}/things` }), trusted),
    ).toBe(false);
  });

  it('a malformed request URL (no Request can hold one) is read only when Origin is present', () => {
    const malformed = (headers: Record<string, string>) =>
      ({ method: 'POST', url: 'not a url', headers: new Headers(headers) }) as unknown as Request;
    expect(isAllowedOrigin(malformed({}), trusted)).toBe(true);
    expect(isAllowedOrigin(malformed({ 'sec-fetch-site': 'cross-site' }), trusted)).toBe(false);
    expect(() => isAllowedOrigin(malformed({ origin: APP }), trusted)).toThrow(TypeError);
  });
});

describe('isAllowedWriteOrigin', () => {
  it('lets reads through from anywhere', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      expect(isAllowedWriteOrigin(request(method, { origin: 'https://evil.test' }), trusted)).toBe(true);
  });

  it('holds every write to the origin rules', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(isAllowedWriteOrigin(request(method, { origin: 'https://evil.test' }), trusted)).toBe(false);
      expect(isAllowedWriteOrigin(request(method, { 'sec-fetch-site': 'cross-site' }), trusted)).toBe(false);
      expect(isAllowedWriteOrigin(request(method, { origin: PORTAL }), trusted)).toBe(true);
    }
  });
});

describe('originDecision', () => {
  const EVIL = 'https://evil.test';
  const ALLOWED = { allowed: true };
  const malformed = (headers: Record<string, string> = {}): OriginRequest => ({
    method: 'POST',
    url: 'not a url',
    headers: new Headers(headers),
  });

  it('gives the reason for each refusal under the default rules', () => {
    expect(originDecision(request('POST', { origin: APP }), { trusted })).toEqual(ALLOWED);
    expect(originDecision(request('POST', { origin: PORTAL }), { trusted })).toEqual(ALLOWED);
    expect(originDecision(request('POST'))).toEqual(ALLOWED);
    expect(originDecision(request('POST', { origin: EVIL }), { trusted })).toEqual({
      allowed: false,
      reason: 'untrusted_origin',
      origin: EVIL,
    });
    expect(originDecision(request('POST', { origin: 'null' }), { trusted })).toEqual({
      allowed: false,
      reason: 'opaque_origin',
      origin: 'null',
    });
    expect(originDecision(request('POST', { 'sec-fetch-site': 'cross-site' }), { trusted })).toEqual({
      allowed: false,
      reason: 'cross_site',
      fetchSite: 'cross-site',
    });
  });

  it('agrees with isAllowedOrigin on every row of the default table', () => {
    const rows: Record<string, string>[] = [
      {},
      { origin: APP },
      { origin: PORTAL },
      { origin: EVIL },
      { origin: 'null' },
      { origin: '' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
      { origin: APP, 'sec-fetch-site': 'cross-site' },
      { referer: `${EVIL}/page` },
    ];
    for (const headers of rows)
      for (const method of ['GET', 'POST']) {
        const label = `${method} ${JSON.stringify(headers)}`;
        expect(originDecision(request(method, headers), { trusted }).allowed, label).toBe(
          isAllowedOrigin(request(method, headers), trusted),
        );
        expect(writeOriginDecision(request(method, headers), { trusted }).allowed, label).toBe(
          isAllowedWriteOrigin(request(method, headers), trusted),
        );
      }
  });

  it('by default a literal null in the trusted list still matches Origin: null', () => {
    // Kept as it was before `refuseOpaqueOrigin` existed. Listed for the owner in TD-52.
    expect(originDecision(request('POST', { origin: 'null' }), { trusted: () => ['null'] })).toEqual(ALLOWED);
  });

  describe('writeOriginDecision', () => {
    it('passes safe methods and holds writes to the rules it is given', () => {
      const rules = { trusted, withoutOrigin: 'same-origin-only' } as const;
      for (const method of ['GET', 'head', 'OPTIONS'])
        expect(writeOriginDecision(request(method, { origin: EVIL }), rules)).toEqual(ALLOWED);
      expect(writeOriginDecision(malformed(), { refuseUnreadableUrl: true })).toEqual({
        allowed: false,
        reason: 'unreadable_url',
      });
      expect(writeOriginDecision({ ...malformed(), method: 'GET' }, { refuseUnreadableUrl: true })).toEqual(
        ALLOWED,
      );
      expect(writeOriginDecision(request('POST', { 'sec-fetch-site': 'same-site' }), rules)).toEqual({
        allowed: false,
        reason: 'cross_site',
        fetchSite: 'same-site',
      });
    });
  });

  describe("rule withoutOrigin: 'same-origin-only' (CRM)", () => {
    const rules = { trusted, withoutOrigin: 'same-origin-only' } as const;

    it('with no Origin, passes only same-origin, none or no Sec-Fetch-Site', () => {
      for (const site of ['same-origin', 'none'])
        expect(originDecision(request('POST', { 'sec-fetch-site': site }), rules), site).toEqual(ALLOWED);
      expect(originDecision(request('POST'), rules)).toEqual(ALLOWED);
      for (const fetchSite of ['cross-site', 'same-site', 'something-new'])
        expect(originDecision(request('POST', { 'sec-fetch-site': fetchSite }), rules), fetchSite).toEqual({
          allowed: false,
          reason: 'cross_site',
          fetchSite,
        });
    });

    it('changes nothing when an Origin is present', () => {
      expect(
        originDecision(request('POST', { origin: PORTAL, 'sec-fetch-site': 'same-site' }), rules),
      ).toEqual(ALLOWED);
      expect(
        originDecision(request('POST', { origin: EVIL, 'sec-fetch-site': 'same-origin' }), rules),
      ).toEqual({ allowed: false, reason: 'untrusted_origin', origin: EVIL });
    });

    it("is the default when set to 'refuse-cross-site'", () => {
      const loose = { trusted, withoutOrigin: 'refuse-cross-site' } as const;
      expect(originDecision(request('POST', { 'sec-fetch-site': 'same-site' }), loose)).toEqual(ALLOWED);
      expect(originDecision(request('POST', { 'sec-fetch-site': 'cross-site' }), loose).allowed).toBe(false);
    });
  });

  describe('rule refuseOpaqueOrigin (CRM)', () => {
    it('refuses Origin: null even when the trusted list holds it', () => {
      const rules = { trusted: () => ['null', PORTAL], refuseOpaqueOrigin: true };
      expect(originDecision(request('POST', { origin: 'null' }), rules)).toEqual({
        allowed: false,
        reason: 'opaque_origin',
        origin: 'null',
      });
      expect(originDecision(request('POST', { origin: PORTAL }), rules)).toEqual(ALLOWED);
    });
  });

  describe('rule refuseUnreadableUrl (CRM)', () => {
    it('refuses a request URL that cannot be parsed, before any header', () => {
      const refusal = { allowed: false, reason: 'unreadable_url' };
      const rules = { trusted, refuseUnreadableUrl: true };
      expect(originDecision(malformed(), rules)).toEqual(refusal);
      expect(originDecision(malformed({ origin: PORTAL }), rules)).toEqual(refusal);
      expect(originDecision(malformed({ 'sec-fetch-site': 'same-origin' }), rules)).toEqual(refusal);
    });

    it('without it, the URL is read only for an Origin, and an unreadable one throws', () => {
      expect(originDecision(malformed(), { trusted })).toEqual(ALLOWED);
      expect(() => originDecision(malformed({ origin: PORTAL }), { trusted })).toThrow(TypeError);
    });

    it('changes nothing for a readable URL', () => {
      const rules = { trusted, refuseUnreadableUrl: true };
      expect(originDecision(request('POST', { origin: APP }), rules)).toEqual(ALLOWED);
      expect(originDecision(request('POST', { origin: EVIL }), rules).allowed).toBe(false);
    });
  });

  describe('rule appHost (WMS)', () => {
    const host = 'pulse.kitstak.test';

    it('knows the app by host, whatever the scheme of the Origin', () => {
      expect(originDecision(request('POST', { origin: APP }), { appHost: host })).toEqual(ALLOWED);
      expect(originDecision(request('POST', { origin: `http://${host}` }), { appHost: host })).toEqual(
        ALLOWED,
      );
    });

    it('refuses another host, another port, a look-alike and an Origin that is no URL', () => {
      for (const origin of [EVIL, `${APP}:8443`, `${APP}.evil.test`, 'not a url'])
        expect(originDecision(request('POST', { origin }), { appHost: host }), origin).toEqual({
          allowed: false,
          reason: 'untrusted_origin',
          origin,
        });
      expect(originDecision(request('POST', { origin: 'null' }), { appHost: host })).toEqual({
        allowed: false,
        reason: 'opaque_origin',
        origin: 'null',
      });
    });

    it('uses the given host, not the request URL', () => {
      const other = { appHost: 'wms.kitstak.test' };
      expect(originDecision(request('POST', { origin: APP }), other).allowed).toBe(false);
      expect(originDecision(request('POST', { origin: 'https://wms.kitstak.test' }), other)).toEqual(ALLOWED);
      expect(originDecision(malformed({ origin: APP }), { appHost: host })).toEqual(ALLOWED);
    });

    it('with an unknown host (null) matches no Origin, and still passes a request without one', () => {
      expect(originDecision(request('POST', { origin: APP }), { appHost: null }).allowed).toBe(false);
      expect(originDecision(request('POST', { origin: 'not a url' }), { appHost: null }).allowed).toBe(false);
      expect(originDecision(request('POST'), { appHost: null })).toEqual(ALLOWED);
    });

    it('still allows a trusted origin when a list is given, and none when it is not', () => {
      expect(originDecision(request('POST', { origin: PORTAL }), { appHost: host, trusted })).toEqual(
        ALLOWED,
      );
      expect(originDecision(request('POST', { origin: PORTAL }), { appHost: host }).allowed).toBe(false);
    });
  });

  describe('rule crossSiteBeatsOrigin (WMS)', () => {
    const rules = { trusted, crossSiteBeatsOrigin: true };

    it('refuses Sec-Fetch-Site: cross-site even with an allowed Origin', () => {
      for (const origin of [APP, PORTAL])
        expect(
          originDecision(request('POST', { origin, 'sec-fetch-site': 'cross-site' }), rules),
          origin,
        ).toEqual({ allowed: false, reason: 'cross_site', fetchSite: 'cross-site' });
    });

    it('changes nothing for any other Sec-Fetch-Site value', () => {
      for (const site of ['same-origin', 'same-site', 'none']) {
        expect(originDecision(request('POST', { origin: APP, 'sec-fetch-site': site }), rules), site).toEqual(
          ALLOWED,
        );
        expect(
          originDecision(request('POST', { origin: EVIL, 'sec-fetch-site': site }), rules).allowed,
          site,
        ).toBe(false);
      }
    });
  });
});

describe('sendsJson', () => {
  const typed = (type?: string) =>
    new Request('https://app.test', { method: 'POST', headers: type ? { 'content-type': type } : {} });

  it('takes application/json in any case, with or without parameters', () => {
    for (const type of ['application/json', 'Application/JSON; charset=utf-8', 'application/json;v=1'])
      expect(sendsJson(typed(type)), type).toBe(true);
  });

  it('refuses a type that only starts the same, any other type and none', () => {
    for (const type of [
      'application/jsonp',
      'application/json5',
      'text/plain',
      'multipart/form-data',
      undefined,
    ])
      expect(sendsJson(typed(type)), String(type)).toBe(false);
  });
});

describe('corsHeaders', () => {
  it('answers a trusted origin with credentialed CORS headers', () => {
    expect(corsHeaders(request('GET', { origin: PORTAL }), trusted)).toEqual({
      'Access-Control-Allow-Origin': PORTAL,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
  });

  it('gives no headers to any other origin, no origin, or when trusted origins are unreadable', () => {
    expect(corsHeaders(request('GET', { origin: 'https://evil.test' }), trusted)).toEqual({});
    expect(corsHeaders(request('GET', { origin: 'null' }), trusted)).toEqual({});
    expect(corsHeaders(request('GET'), trusted)).toEqual({});
    expect(corsHeaders(request('GET', { origin: PORTAL }), unreadable)).toEqual({});
  });
});
