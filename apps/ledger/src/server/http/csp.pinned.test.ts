/**
 * Pins the exact Content-Security-Policy text Ledger sends, character for character. `csp.test.ts`
 * reads the policy directive by directive; this file holds the whole header, so a move of the
 * builder (T-13) or a later edit cannot change one byte of it without a failing test.
 */
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';
import {
  buildContentSecurityPolicy,
  createNonce,
  NONCE_HEADER,
  portalConnectSources,
  PRINT_PAGE_CONTENT_SECURITY_POLICY,
} from './csp';

const production = (nonce: string, connect = ''): string =>
  "default-src 'self'; " +
  `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'; ` +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' blob: data: https:; " +
  "font-src 'self' data:; " +
  `connect-src 'self'${connect}; ` +
  "media-src 'self' blob:; " +
  "worker-src 'self' blob:; " +
  "frame-src 'none'; " +
  "frame-ancestors 'none'; " +
  "form-action 'self'; " +
  "base-uri 'self'; " +
  "object-src 'none'; " +
  "manifest-src 'self'; " +
  'upgrade-insecure-requests';

const development = (nonce: string, connect = ''): string =>
  "default-src 'self'; " +
  `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'; ` +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' blob: data: https:; " +
  "font-src 'self' data:; " +
  `connect-src 'self'${connect} ws: wss:; ` +
  "media-src 'self' blob:; " +
  "worker-src 'self' blob:; " +
  "frame-src 'none'; " +
  "frame-ancestors 'none'; " +
  "form-action 'self'; " +
  "base-uri 'self'; " +
  "object-src 'none'; " +
  "manifest-src 'self'";

afterEach(() => vi.unstubAllEnvs());

describe('Ledger Content-Security-Policy, the exact text', () => {
  it('production policy', () => {
    expect(buildContentSecurityPolicy('abc123', false)).toBe(production('abc123'));
    expect(buildContentSecurityPolicy('abc123', false, [])).toBe(production('abc123'));
    expect(buildContentSecurityPolicy('abc123', false, ['https://kitstak.app'])).toBe(
      production('abc123', ' https://kitstak.app'),
    );
  });

  it('development policy', () => {
    expect(buildContentSecurityPolicy('abc123', true)).toBe(development('abc123'));
    expect(buildContentSecurityPolicy('abc123', true, ['http://localhost:3300'])).toBe(
      development('abc123', ' http://localhost:3300'),
    );
  });

  it('keeps every connect source, in the order given, and does not check them', () => {
    expect(buildContentSecurityPolicy('n', false, ['https://a.example', 'https://b.example'])).toBe(
      production('n', ' https://a.example https://b.example'),
    );
    expect(buildContentSecurityPolicy('n', true, ['https://a.example', 'https://b.example'])).toBe(
      development('n', ' https://a.example https://b.example'),
    );
  });

  it('writes the nonce into the policy as it is given', () => {
    expect(buildContentSecurityPolicy('', false)).toBe(production(''));
    expect(buildContentSecurityPolicy('AAAAAAAAAAAAAAAAAAAAAA==', false)).toBe(
      production('AAAAAAAAAAAAAAAAAAAAAA=='),
    );
  });

  it('reads the Portal origin from the address given or from NEXT_PUBLIC_PORTAL_URL', () => {
    expect(portalConnectSources('https://kitstak.app/')).toEqual(['https://kitstak.app']);
    expect(portalConnectSources('https://kitstak.app/search?q=1#top')).toEqual(['https://kitstak.app']);
    expect(portalConnectSources('https://portal.example:8443/x')).toEqual(['https://portal.example:8443']);
    expect(portalConnectSources('https://KitStak.App:443')).toEqual(['https://kitstak.app']);
    expect(portalConnectSources('not a url')).toEqual([]);
    expect(portalConnectSources('')).toEqual([]);

    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://portal.kitstak.test/path');
    expect(portalConnectSources()).toEqual(['https://portal.kitstak.test']);
    expect(portalConnectSources(undefined)).toEqual(['https://portal.kitstak.test']);
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'not a url');
    expect(portalConnectSources()).toEqual([]);
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', '');
    expect(portalConnectSources()).toEqual([]);
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', undefined);
    expect(portalConnectSources()).toEqual(['http://localhost:3300']);
    expect(portalConnectSources(undefined)).toEqual(['http://localhost:3300']);
  });

  it('makes a 16 byte nonce in base64', () => {
    const nonce = createNonce();
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(atob(nonce)).toHaveLength(16);
    expect(createNonce()).not.toBe(nonce);
  });

  it('nonce header name and print page policy', () => {
    expect(NONCE_HEADER).toBe('x-nonce');
    expect(PRINT_PAGE_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
  });
});

describe('Ledger proxy, the exact header on a page', () => {
  const send = (url: string) => {
    const response = proxy(new NextRequest(url));
    const policy = response.headers.get('content-security-policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? '';
    return { response, policy, nonce };
  };

  it('development, with the Portal origin from the environment', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'http://localhost:3300');
    const { response, policy, nonce } = send('http://localhost:3700/invoices');
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(policy).toBe(development(nonce, ' http://localhost:3300'));
    expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    expect(response.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
  });

  it('production, with the Portal origin from the environment', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://kitstak.app');
    const { response, policy, nonce } = send('https://ledger.kitstak.app/invoices');
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(policy).toBe(production(nonce, ' https://kitstak.app'));
    expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    expect(response.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
  });

  it('production, with no Portal address set: the local default stays in the policy', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', undefined);
    const { policy, nonce } = send('https://ledger.kitstak.app/invoices');
    expect(policy).toBe(production(nonce, ' http://localhost:3300'));
  });

  it('production, with a Portal address that is not a URL: own origin only', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'not a url');
    const { policy, nonce } = send('https://ledger.kitstak.app/invoices');
    expect(policy).toBe(production(nonce));
  });

  it('any NODE_ENV other than production gets the development policy', () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://kitstak.app');
    const { policy, nonce } = send('http://localhost:3700/invoices');
    expect(policy).toBe(development(nonce, ' https://kitstak.app'));
  });
});
