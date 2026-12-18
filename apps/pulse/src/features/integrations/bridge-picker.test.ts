import { QueryClient, QueryObserver, useQuery } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { currentRecord as resolvePick, useRecordSearch } from './api';

// Capture the hook's actual query function without mounting a browser or calling a provider.
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: vi.fn(({ queryFn }: { queryFn: () => Promise<unknown> }) => ({ data: queryFn() })),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const selection = {
  id: '1',
  type: 'crm_deal',
  title: 'Old deal',
  subtitle: null,
  status: null,
  tone: 'quiet',
  path: null,
  linkedJobNumber: null,
} as const;
const available = () => false;

it('discards a previous selection when the provider is removed', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code: 'NOT_ENTITLED', message: 'Unavailable' } }, { status: 402 }),
  );
  const rows = await useRecordSearch('crm_deal', '', true).data;
  expect(rows).toEqual([]);
  expect(resolvePick(selection, rows ?? [], available)).toBeUndefined();
});

it('keeps role refusals distinct from a missing provider', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code: 'FORBIDDEN', message: 'No access' } }, { status: 403 }),
  );
  await expect(useRecordSearch('crm_deal', '', true).data).rejects.toMatchObject({
    code: 'FORBIDDEN',
    status: 403,
  });
});

it('only links the latest selectable result for the same type and id', () => {
  const fresh = { ...selection, title: 'New deal' };
  expect(resolvePick(selection, [fresh], available)).toBe(fresh);
  expect(resolvePick(selection, [{ ...fresh, type: 'pm_project' }], available)).toBeUndefined();
  expect(resolvePick(selection, [{ ...fresh, id: '2' }], available)).toBeUndefined();
  expect(resolvePick(selection, [fresh], () => true)).toBeUndefined();
  expect(resolvePick(null, [fresh], available)).toBeUndefined();
});

it.each([['CRM records', (q: string) => useRecordSearch('crm_deal', q, true).data]] as const)(
  '%s: A, then a denied B, then A never restores cached choices',
  async (_, search) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000 } } });
    const fetch = vi
      .fn(async () =>
        Response.json({ error: { code: 'NOT_ENTITLED', message: 'Unavailable' } }, { status: 402 }),
      )
      .mockResolvedValueOnce(Response.json({ data: [selection] }));
    vi.stubGlobal('fetch', fetch);
    let observer: QueryObserver<unknown, unknown> | undefined;
    const query = vi.mocked(useQuery);
    query.mockImplementation((options) => {
      if (!observer) {
        observer = new QueryObserver(client, options);
        observer.subscribe(() => {});
      } else observer.setOptions(options);
      return observer.getCurrentResult();
    });
    try {
      search('A');
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      expect(search('A')).toEqual([selection]);
      const whileSearchingB = search('B');
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      expect(search('B') ?? []).toEqual([]);
      // The original query is still cached. No row may be used before revalidation.
      expect(search('A')).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(3);
      await vi.waitFor(() => expect(client.isFetching()).toBe(0));
      expect(search('A') ?? []).toEqual([]);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(whileSearchingB).toBeUndefined();
    } finally {
      observer?.destroy();
      client.clear();
      query.mockReset();
    }
  },
);
