import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildContentSecurityPolicy,
  createNonce,
  NONCE_HEADER,
  portalConnectSources,
  PRINT_PAGE_CONTENT_SECURITY_POLICY,
} from './content-security-policy';

afterEach(() => vi.unstubAllEnvs());

describe('shared Content-Security-Policy', () => {
  it('production: nonce scripts only, no eval, no sockets, no frames, https upgrade', () => {
    expect(buildContentSecurityPolicy('abc123', false, ['https://kitstak.app'])).toBe(
      "default-src 'self'; script-src 'self' 'nonce-abc123' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; font-src 'self' data:; connect-src 'self' https://kitstak.app; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'; manifest-src 'self'; upgrade-insecure-requests",
    );
  });

  it('development: adds eval and websockets, drops the https upgrade, changes nothing else', () => {
    expect(buildContentSecurityPolicy('abc123', true)).toBe(
      "default-src 'self'; script-src 'self' 'nonce-abc123' 'strict-dynamic' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; font-src 'self' data:; connect-src 'self' ws: wss:; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'; object-src 'none'; manifest-src 'self'",
    );
  });

  it('never allows inline scripts by a blanket rule, whatever the connect sources', () => {
    for (const isDev of [true, false]) {
      const policy = buildContentSecurityPolicy('n', isDev, ['https://a.example', 'https://b.example']);
      const scripts = policy.split('; ').find((part) => part.startsWith('script-src ')) ?? '';
      expect(scripts).not.toContain("'unsafe-inline'");
      expect(policy).toContain("connect-src 'self' https://a.example https://b.example");
    }
  });

  it('reads the Portal origin from the address it is given, never from the environment', () => {
    vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://from-env.example');
    expect(portalConnectSources(undefined)).toEqual(['http://localhost:3300']);
    expect(portalConnectSources('https://kitstak.app/search?q=1')).toEqual(['https://kitstak.app']);
    expect(portalConnectSources('not a url')).toEqual([]);
    expect(portalConnectSources('')).toEqual([]);
  });

  it('makes a new 16 byte nonce every time', () => {
    const seen = new Set(Array.from({ length: 200 }, () => createNonce()));
    expect(seen.size).toBe(200);
    for (const nonce of seen) {
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(atob(nonce)).toHaveLength(16);
    }
  });

  it('nonce header name and print page policy', () => {
    expect(NONCE_HEADER).toBe('x-nonce');
    expect(PRINT_PAGE_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
  });
});
