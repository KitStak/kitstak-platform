import { afterEach, describe, expect, it, vi } from 'vitest';

const execute = vi.fn();
const logError = vi.fn();
vi.mock('@/server/db', () => ({ db: { execute: (...args: unknown[]) => execute(...args) } }));
vi.mock('@/server/log', () => ({ log: { error: (...args: unknown[]) => logError(...args) } }));

const { GET } = await import('./route');

afterEach(() => {
  execute.mockReset();
  logError.mockReset();
});

describe('GET /api/health', () => {
  it('answers ok when the database answers', async () => {
    execute.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok', app: 'kitstak-projects', database: 'ok' });
    expect(logError).not.toHaveBeenCalled();
  });

  it('answers 503 down and logs the cause, without putting it in the response', async () => {
    execute.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:5432'));
    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ status: 'down', app: 'kitstak-projects', database: 'down' });
    expect(body).not.toContain('ECONNREFUSED');
    expect(logError).toHaveBeenCalledWith(
      'health check failed',
      expect.objectContaining({ route: 'GET /api/health' }),
    );
  });
});
