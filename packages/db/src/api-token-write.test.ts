import { describe, expect, it } from 'vitest';
import { collectIds, isPlatformBearer, TOKEN_LIMITS, TokenRateLimiter, wantsDryRun } from './api-token-write';

const A = '11111111-1111-4111-8111-111111111111';

describe('api token write helpers', () => {
  it('tells platform tokens apart and reads the dry run header strictly', () => {
    expect(isPlatformBearer(new Headers({ authorization: 'bearer  ks_pat_x' }))).toBe(true);
    expect(isPlatformBearer(new Headers({ authorization: 'Bearer ks_live_x' }))).toBe(false);
    expect(wantsDryRun(new Headers())).toBe(false);
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': 'false' }))).toBe(false);
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': 'yes' }))).toBe(true);
  });

  it('collects ids only, never text', () => {
    expect(
      collectIds({ projectId: A, title: 'Secret' }, [{ id: A, name: 'Secret' }, { id: 'x' }, null]),
    ).toEqual({ path: { projectId: A }, ids: [A] });
  });

  it('keeps project and program keys, and nothing that only looks like one', () => {
    expect(collectIds({ key: 'GLOVE', containerKey: 'FRA', name: 'GLOVE' }, null).path).toEqual({
      key: 'GLOVE',
      containerKey: 'FRA',
    });
    expect(collectIds({ key: 'my secret' }, { key: 'OPS' }).path).toEqual({});
    expect(collectIds({}, { key: 'OPS' }).path).toEqual({ key: 'OPS' });
  });

  it('keeps the ids of a batch that returns only a count', () => {
    expect(collectIds({ ids: [A, 'x'] }, { changed: 1 }).ids).toEqual([A]);
    expect(
      collectIds({ entries: [{ buildId: A, qty: '5' }] }, { sheet: {}, createdBuildIds: [A] }).ids,
    ).toEqual([A]);
    expect(collectIds({}, { createdIds: [A], skipped: [] }).ids).toEqual([A]);
    expect(collectIds({}, { entries: [{ id: A, note: 'Secret' }], created: 1 }).ids).toEqual([A]);
    expect(collectIds({}, { entry: { id: A }, riskStatus: 'ok' }).ids).toEqual([A]);
  });

  it('limits per kind and subject, and refills', () => {
    let now = 0;
    const limiter = new TokenRateLimiter(() => now);
    expect(limiter.take('write', 'a', TOKEN_LIMITS.write.capacity)).toBe(0);
    expect(limiter.take('write', 'a')).toBeGreaterThan(0);
    expect(limiter.take('write', 'b')).toBe(0);
    expect(limiter.take('read', 'a')).toBe(0);
    now += 1_000;
    expect(limiter.take('write', 'a', TOKEN_LIMITS.write.refillPerSecond)).toBe(0);
    expect(limiter.take('write', 'a')).toBeGreaterThan(0);
    now += 10_000_000;
    expect(limiter.take('write', 'a', TOKEN_LIMITS.write.capacity + 1)).toBeGreaterThan(0);
  });
});
