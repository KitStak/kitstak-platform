import { QueryClient, useQuery } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { useProgramPulse } from './use-programs';

// Exercise the hook's real key and request against a single cache across a month boundary.
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQuery: vi.fn(),
}));

it('requests and caches Pulse reports by the same month as the program summary', async () => {
  const client = new QueryClient();
  const fetch = vi.fn(async (path: string) =>
    Response.json({ data: { month: new URL(path, 'https://projects.example').searchParams.get('month') } }),
  );
  vi.stubGlobal('fetch', fetch);
  const query = vi.mocked(useQuery);
  try {
    for (const month of ['2026-12', '2027-01', '2026-12']) {
      useProgramPulse('MINT', month);
      const options = query.mock.lastCall![0];
      expect(options.queryKey).toEqual(['program', 'MINT', 'pulse', month]);
      expect(await client.fetchQuery(options)).toEqual({ month });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    client.clear();
    vi.unstubAllGlobals();
  }
});
