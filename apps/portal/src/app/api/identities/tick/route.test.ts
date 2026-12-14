import { it, expect, vi } from 'vitest';
const m = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn(), env: { CRON_SECRET: '' } }));
vi.mock('@/server/env', () => ({ env: m.env }));
vi.mock('@/server/db', () => ({ getPool: () => m }));
import { GET } from './route';

it('rejects missing configuration and incorrect authorization before database access', async () => {
  const req = new Request('https://example.invalid');
  expect((await GET(req)).status).toBe(503);
  m.env.CRON_SECRET = 'test-only';
  expect((await GET(req)).status).toBe(401);
  expect(m.query).not.toHaveBeenCalled();
});

it('discards disconnected clients and processes the next organization', async () => {
  m.env.CRON_SECRET = 'test-only';
  const broken = { query: vi.fn().mockRejectedValue(new Error('closed')), release: vi.fn() };
  const ok = { query: vi.fn().mockResolvedValue({ rows: [{ n: 3 }] }), release: vi.fn() };
  m.query.mockResolvedValueOnce({ rows: [{ id: 'a' }, { id: 'b' }] });
  m.connect.mockResolvedValueOnce(broken).mockResolvedValueOnce(ok);
  const result = await GET(
    new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
  );
  expect(await result.json()).toEqual({ ok: false, added: 3, processed: 1, failed: 1 });
  expect(broken.release).toHaveBeenCalledWith(true);
  expect(ok.query).toHaveBeenCalledWith('select core.complete_extension_links($1::uuid)', ['b']);
  expect(ok.release).toHaveBeenCalledWith(false);
});
