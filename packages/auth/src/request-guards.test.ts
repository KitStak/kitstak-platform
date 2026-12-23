import { describe, expect, it } from 'vitest';
import {
  boolParam,
  jsonReader,
  corsHeaders,
  isAllowedOrigin,
  isAllowedWriteOrigin,
  isSafeMethod,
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
