/**
 * The full decision table of the CRM origin check (`checkRequestOrigin`), one row per case, with
 * the exact refusal reason. `withApi` and `src/proxy.ts` put that reason in the 403 details, so
 * the reason text is part of the contract. These rows were pinned before the rule moved into
 * `@kitstak/auth/request-guards` and must pass unchanged after it.
 */
import { describe, expect, it } from 'vitest';
import { checkRequestOrigin, isMutatingMethod, SAFE_METHODS } from './origin';

const APP = 'https://crm.kitstak.test';
const PORTAL = 'https://portal.kitstak.test';
const URL_ = `${APP}/api/v1/boards`;
const TRUSTED = [PORTAL];
const OK = { ok: true };
const refused = (reason: string) => ({ ok: false, reason });

function check(method: string, headers: Record<string, string> = {}, url: string = URL_) {
  return checkRequestOrigin(method, new Headers(headers), url, TRUSTED);
}

describe('CRM origin decision table', () => {
  it('safe methods pass whatever the headers say', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get', 'Options']) {
      expect(check(method, { origin: 'https://evil.test' }), method).toEqual(OK);
      expect(check(method, { origin: 'null' }), method).toEqual(OK);
      expect(check(method, { 'sec-fetch-site': 'cross-site' }), method).toEqual(OK);
      expect(check(method, {}, 'not a url'), method).toEqual(OK);
    }
    expect([...SAFE_METHODS].sort()).toEqual(['GET', 'HEAD', 'OPTIONS']);
  });

  it('every other method is a mutation, in any case', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'Delete', 'TRACE'])
      expect(isMutatingMethod(method), method).toBe(true);
    for (const method of ['GET', 'head', 'Options']) expect(isMutatingMethod(method), method).toBe(false);
    expect(check('post', { origin: 'https://evil.test' })).toEqual(
      refused('Untrusted origin https://evil.test'),
    );
  });

  it('same origin passes, with or without trusted origins', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
      expect(check(method, { origin: APP }), method).toEqual(OK);
    expect(checkRequestOrigin('POST', new Headers({ origin: APP }), URL_, [])).toEqual(OK);
  });

  it('a trusted sibling origin passes, only while it is in the list', () => {
    expect(check('POST', { origin: PORTAL })).toEqual(OK);
    expect(checkRequestOrigin('POST', new Headers({ origin: PORTAL }), URL_, [])).toEqual(
      refused(`Untrusted origin ${PORTAL}`),
    );
  });

  it('a foreign origin is refused and named in the reason', () => {
    for (const origin of [
      'https://evil.test',
      `${APP}.evil.test`,
      'http://crm.kitstak.test',
      `${APP}:8443`,
      'not a url',
    ])
      expect(check('POST', { origin }), origin).toEqual(refused(`Untrusted origin ${origin}`));
  });

  it('an opaque Origin: null is refused', () => {
    expect(check('POST', { origin: 'null' })).toEqual(refused('Opaque origin'));
    expect(check('DELETE', { origin: 'null', 'sec-fetch-site': 'same-origin' })).toEqual(
      refused('Opaque origin'),
    );
  });

  it('no Origin: only Sec-Fetch-Site same-origin and none pass', () => {
    expect(check('POST', { 'sec-fetch-site': 'same-origin' })).toEqual(OK);
    expect(check('POST', { 'sec-fetch-site': 'none' })).toEqual(OK);
    expect(check('POST', { 'sec-fetch-site': 'cross-site' })).toEqual(
      refused('Cross-site request (cross-site)'),
    );
    expect(check('POST', { 'sec-fetch-site': 'same-site' })).toEqual(
      refused('Cross-site request (same-site)'),
    );
    expect(check('POST', { 'sec-fetch-site': 'something-new' })).toEqual(
      refused('Cross-site request (something-new)'),
    );
  });

  it('no Origin and no Sec-Fetch-Site passes (server to server)', () => {
    expect(check('POST')).toEqual(OK);
    expect(check('DELETE')).toEqual(OK);
  });

  it('an empty Origin counts as no Origin', () => {
    expect(check('POST', { origin: '' })).toEqual(OK);
    expect(check('POST', { origin: '', 'sec-fetch-site': 'cross-site' })).toEqual(
      refused('Cross-site request (cross-site)'),
    );
  });

  it('a malformed request URL is refused before any header is read', () => {
    expect(check('POST', {}, 'not a url')).toEqual(refused('Invalid request URL'));
    expect(check('POST', { origin: PORTAL }, 'not a url')).toEqual(refused('Invalid request URL'));
    expect(check('POST', { 'sec-fetch-site': 'same-origin' }, '/api/v1/boards')).toEqual(
      refused('Invalid request URL'),
    );
  });

  it('Referer is never read', () => {
    expect(check('POST', { referer: 'https://evil.test/page' })).toEqual(OK);
    expect(check('POST', { origin: 'https://evil.test', referer: `${APP}/boards` })).toEqual(
      refused('Untrusted origin https://evil.test'),
    );
  });

  it('when Origin is present it decides alone; Sec-Fetch-Site is not read', () => {
    expect(check('POST', { origin: APP, 'sec-fetch-site': 'cross-site' })).toEqual(OK);
    expect(check('POST', { origin: PORTAL, 'sec-fetch-site': 'cross-site' })).toEqual(OK);
    expect(check('POST', { origin: 'https://evil.test', 'sec-fetch-site': 'same-origin' })).toEqual(
      refused('Untrusted origin https://evil.test'),
    );
  });
});
