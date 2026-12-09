import { afterEach, describe, expect, it, vi } from 'vitest';
import { senderAddress } from './sender';

const from = (headers: Record<string, string>) => new Request('http://crew.test/api', { headers });

describe('the sender of a public request (the trusted proxy rule of sign in)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('never trusts a forwarded chain a client can write, when no proxy is trusted', () => {
    const spoofed = ['1.1.1.1', '2.2.2.2', '3.3.3.3'].map((ip) =>
      senderAddress(from({ 'x-forwarded-for': `${ip}, 9.9.9.9` }), undefined),
    );
    expect(new Set(spoofed).size).toBe(1);
    expect(spoofed[0]).not.toBe('1.1.1.1');
    expect(senderAddress(from({ 'x-real-ip': '1.1.1.1' }), undefined)).not.toBe('1.1.1.1');
  });

  it('takes the single value the platform sets, and the first hop that is not a trusted proxy', () => {
    expect(senderAddress(from({ 'x-forwarded-for': '203.0.113.7' }), undefined)).toBe('203.0.113.7');
    expect(senderAddress(from({ 'x-forwarded-for': '1.1.1.1, 203.0.113.7, 10.0.0.2' }), '10.0.0.0/8')).toBe(
      '203.0.113.7',
    );
  });
});
