import { it, expect, vi } from 'vitest';
const m = vi.hoisted(() => ({
  query: vi.fn(),
  reconcile: vi.fn(),
  connect: vi.fn(),
  env: {
    CRON_SECRET: '',
    DATABASE_URL: 'postgresql://postgres.other@aws-1-us-west-1.pooler.supabase.com:6543/postgres',
  },
}));
vi.mock('./signal-access', () => ({ reconcileWorkspaceSignals: m.reconcile }));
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

it('leaves the queue untouched when the link owner migration is missing', async () => {
  m.env.CRON_SECRET = 'test-only';
  m.query.mockClear().mockResolvedValueOnce({ rows: [{ ready: false }] });
  m.connect.mockClear();
  const result = await GET(
    new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
  );
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({ ok: false, error: { code: 'link_graph_unavailable' } });
  expect(m.query).toHaveBeenCalledOnce();
  expect(m.connect).not.toHaveBeenCalled();
});

it('discards disconnected clients and processes the next organization', async () => {
  m.env.CRON_SECRET = 'test-only';
  const broken = { query: vi.fn().mockRejectedValue(new Error('closed')), release: vi.fn() };
  const ok = {
    query: vi.fn().mockResolvedValue({ rows: [{ n: 3, ready: true, removed: 4 }], rowCount: 2 }),
    release: vi.fn(),
  };
  m.query
    .mockResolvedValueOnce({ rows: [{ ready: true }] })
    .mockResolvedValueOnce({ rows: [{ id: 'a' }, { id: 'b' }] });
  m.connect.mockResolvedValueOnce(broken).mockResolvedValueOnce(ok);
  const result = await GET(
    new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
  );
  expect(await result.json()).toEqual({
    ok: false,
    added: 3,
    programsLinked: 2,
    linksRemoved: 4,
    processed: 1,
    failed: 1,
  });
  expect(broken.release).toHaveBeenCalledWith(true);
  expect(ok.query).toHaveBeenCalledWith('select core.complete_extension_links($1::uuid)', ['b']);
  expect(ok.query).toHaveBeenCalledWith('select core.prune_dead_links($1::uuid) removed', ['b']);
  expect(ok.release).toHaveBeenCalledWith(false);
  expect(m.reconcile).toHaveBeenCalledWith(ok, 'b');
});

it('rolls back both steps when a verified extension cannot be saved', async () => {
  m.env.CRON_SECRET = 'test-only';
  const client = {
    query: vi.fn(async (statement: string) => {
      if (statement.includes('complete_extension_links')) throw new Error('invalid extension');
      return { rows: [{ n: 1 }] };
    }),
    release: vi.fn(),
  };
  m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [{ id: 'a' }] });
  m.connect.mockResolvedValueOnce(client);
  const result = await GET(
    new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
  );
  expect(await result.json()).toEqual({
    ok: false,
    added: 0,
    programsLinked: 0,
    linksRemoved: 0,
    processed: 0,
    failed: 1,
  });
  expect(client.query).toHaveBeenCalledWith('rollback');
  expect(client.query).not.toHaveBeenCalledWith('commit');
  expect(client.query.mock.calls.some(([sql]) => sql.includes('succeeded_at'))).toBe(false);
});

it('commits identity work before opt-in retention and reports cleanup failure separately', async () => {
  vi.stubEnv('KITSTAK_BILL_RETENTION', '1');
  try {
    m.env.CRON_SECRET = 'test-only';
    const client = {
      query: vi.fn(async (statement: string) => {
        if (statement.includes('delete from core.event_outbox')) throw Error('retention failed');
        return { rows: [{ n: 2, removed: 0 }] };
      }),
      release: vi.fn(),
    };
    m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [{ id: 'a' }] });
    m.connect.mockResolvedValueOnce(client);
    const res = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ processed: 1, added: 2, failed: 0, retentionFailures: 1 });
    const order = client.query.mock.calls.map(([s]) => s);
    expect(order.indexOf('commit')).toBeGreaterThan(0);
    expect(order.indexOf('commit')).toBeLessThan(order.indexOf('rollback'));
  } finally {
    vi.unstubAllEnvs();
  }
});

it('closes parked deliveries past 30 days only when the limit is switched on', async () => {
  const run = async () => {
    m.env.CRON_SECRET = 'test-only';
    const client = {
      query: vi.fn(async () => ({ rows: [{ n: 0, removed: 0 }], rowCount: 2 })),
      release: vi.fn(),
    };
    m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [{ id: 'a' }] });
    m.connect.mockResolvedValueOnce(client);
    const res = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    const statements = (client.query.mock.calls as unknown as [string][]).map(([s]) => s);
    return { body: await res.json(), limit: statements.filter((s) => s.includes("'expired")) };
  };
  const off = await run();
  expect(off.limit).toEqual([]);
  expect(off.body).not.toHaveProperty('parkedClosed');
  vi.stubEnv('KITSTAK_PARKED_LIMIT', '1');
  try {
    const on = await run();
    // The outbox receipts and the three older inboxes, two rows each.
    expect(on.limit).toHaveLength(4);
    expect(on.body).toMatchObject({ ok: true, processed: 1, parkedClosed: 8 });
    m.env.CRON_SECRET = 'test-only';
    const client = {
      query: vi.fn(async (statement: string) => {
        // Only the Projects inbox fails. The other three still close.
        if (statement.includes("'expired") && statement.includes('pm.integration_events'))
          throw Error('limit failed');
        return { rows: [{ n: 0, removed: 0 }], rowCount: 2 };
      }),
      release: vi.fn(),
    };
    m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [{ id: 'a' }] });
    m.connect.mockResolvedValueOnce(client);
    const res = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ processed: 1, failed: 0, parkedClosed: 6, parkedFailures: 1 });
    const calls = client.query.mock.calls.map(([statement]) => statement);
    expect(calls.filter((statement) => statement === 'rollback')).toHaveLength(1);
    expect(calls.lastIndexOf('commit')).toBeGreaterThan(calls.indexOf('rollback'));
  } finally {
    vi.unstubAllEnvs();
  }
});

it('rejects a misdirected Preview scheduler before connecting', async () => {
  const previous = m.env.DATABASE_URL;
  vi.stubEnv('VERCEL_ENV', 'preview');
  try {
    m.env.CRON_SECRET = 'test-only';
    m.query.mockClear();
    const r = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, error: { code: 'preview_target_mismatch' } });
    expect(m.query).not.toHaveBeenCalled();
    m.env.DATABASE_URL =
      'postgresql://kitstak_portal.umnaggtdhbchktjuqwef@aws-1-us-west-1.pooler.supabase.com:6543/postgres';
    m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [] });
    const valid = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    expect(valid.status).toBe(200);
    expect(m.query).toHaveBeenCalledTimes(2);
  } finally {
    m.env.DATABASE_URL = previous;
    vi.unstubAllEnvs();
  }
});
it('allows the pinned Preview pool and rejects redirected connections', async () => {
  const { isPreviewTarget } = await import('./preview-target');
  const uri =
    'postgresql://kitstak_portal.umnaggtdhbchktjuqwef@aws-1-us-west-1.pooler.supabase.com:6543/postgres';
  expect(isPreviewTarget(uri, 'shared')).toBe(true);
  expect(isPreviewTarget(uri + '?sslmode=require', 'shared')).toBe(true);
  const branch = 'codex/isolated-release-workers';
  const dedicated =
    uri.replace('umnaggtdhbchktjuqwef', 'dhwlwxnqvqxmeaggjogy').replace('aws-1', 'aws-0') +
    '?sslmode=verify-full';
  expect(isPreviewTarget(uri, branch)).toBe(false);
  expect(isPreviewTarget(dedicated, branch)).toBe(true);
  expect(isPreviewTarget(dedicated, 'shared')).toBe(false);
  expect(isPreviewTarget(dedicated + '&host=other', branch)).toBe(false);
  for (const bad of [
    uri.replace('umnaggtdhbchktjuqwef', 'other'),
    uri.replace('.com:', '.com.invalid:'),
    uri + '?host=another',
    'invalid',
  ])
    expect(isPreviewTarget(bad)).toBe(false);
});

it('reports only committed cleanup counts across tenants', async () => {
  vi.stubEnv('KITSTAK_BILL_RETENTION', '1');
  vi.stubEnv('KITSTAK_QUOTE_RETENTION', '1');
  try {
    m.env.CRON_SECRET = 'test-only';
    m.query
      .mockResolvedValueOnce({ rows: [{ ready: true }] })
      .mockResolvedValueOnce({ rows: [{ id: 'a' }, { id: 'b' }] });
    for (const fail of [false, true]) {
      let commits = 0;
      m.connect.mockResolvedValueOnce({
        release: vi.fn(),
        query: async (s: string) => {
          if (s === 'commit' && ++commits === 2 && fail) throw Error('commit failed');
          return {
            rows: [{ n: 0, removed: 0 }],
            rowCount: s.includes('delete from core.event_recoveries')
              ? 3
              : s.includes('quote.approved')
                ? 2
                : 1,
          };
        },
      });
    }
    const r = await GET(
      new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
    );
    expect(await r.json()).toMatchObject({
      ok: false,
      processed: 2,
      retentionFailures: 1,
      expired: { bills: 1, quotes: 2, recoveries: 3 },
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it('rolls back the workspace if the delivery access lookup fails', async () => {
  m.env.CRON_SECRET = 'test-only';
  const client = { query: vi.fn().mockResolvedValue({ rows: [{ n: 1, removed: 0 }] }), release: vi.fn() };
  m.query.mockResolvedValueOnce({ rows: [{ ready: true }] }).mockResolvedValueOnce({ rows: [{ id: 'c' }] });
  m.connect.mockResolvedValueOnce(client);
  m.reconcile.mockRejectedValueOnce(Error('unavailable'));
  const result = await GET(
    new Request('https://example.invalid', { headers: { authorization: 'Bearer test-only' } }),
  );
  expect(result.status).toBe(500);
  expect(m.reconcile).toHaveBeenCalledWith(client, 'c');
  expect(client.query).toHaveBeenCalledWith('rollback');
  expect(client.query).not.toHaveBeenCalledWith('commit');
});
