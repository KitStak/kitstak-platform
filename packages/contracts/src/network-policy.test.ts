import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientIp, networkAllows, readNetworkPolicy } from './network-policy';

const saved = (settings: unknown) => JSON.stringify({ plan: 'x', kitstak: { settings } });

afterEach(() => vi.unstubAllEnvs());

describe('the network allow list of an organization', () => {
  it('reads what the CRM saved, and nothing is a list that is off', () => {
    expect(readNetworkPolicy(saved({ ipAllowListEnabled: true, ipAllowList: ['203.0.113.0/24'] }))).toEqual({
      enabled: true,
      rules: ['203.0.113.0/24'],
    });
    for (const raw of [null, undefined, '', 'not json', '[]', '{}', '{"kitstak":[]}', saved(null)])
      expect(readNetworkPolicy(raw)).toEqual({ enabled: false, rules: [] });
  });

  it('keeps a list that is on closed when its rules cannot be read', () => {
    for (const ipAllowList of ['203.0.113.9', [1], Array.from({ length: 101 }, () => '0.0.0.0/0')]) {
      const policy = readNetworkPolicy(saved({ ipAllowListEnabled: true, ipAllowList }));
      expect(policy).toEqual({ enabled: true, rules: [] });
      expect(networkAllows(policy, '203.0.113.9')).toBe(false);
    }
  });

  it('allows an address on the list, any address while it is off, and an unknown one only locally', () => {
    const on = { enabled: true, rules: ['203.0.113.0/24'] };
    expect(networkAllows(on, '203.0.113.9')).toBe(true);
    expect(networkAllows(on, '198.51.100.7')).toBe(false);
    expect(networkAllows({ ...on, enabled: false }, '198.51.100.7')).toBe(true);
    expect(networkAllows(on, null)).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(networkAllows(on, null)).toBe(false);
  });

  it('reads the address the last trusted proxy saw, never the first one the caller wrote', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' });
    expect(clientIp(headers, 1)).toBe('198.51.100.7');
    expect(clientIp(headers, 0)).toBeNull();
    expect(clientIp(new Headers())).toBeNull();
  });
});
