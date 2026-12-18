import { usePulseJobSearch } from './link-pulse-job-dialog';
import { QueryClient, QueryObserver, useQuery } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { currentPick as resolvePick } from './current-pick';
import { qk } from '@/lib/query-keys';
import { useIntegrationSearch } from '@/lib/hooks/use-data';

vi.mock('@/server/actions/program-links', () => ({}));

// Capture the hook's actual query function without mounting a browser or calling a provider.
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: vi.fn(({ queryFn }: { queryFn: (ctx: { client: QueryClient }) => Promise<unknown> }) => ({
    data: queryFn({ client: new QueryClient() }),
  })),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const selection = { id: '1', type: 'crm_deal', title: 'Old deal' };
const available = () => false;

it('discards a previous selection when the provider is removed', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code: 'NOT_ENTITLED', message: 'Unavailable' } }, { status: 402 }),
  );
  const rows = await useIntegrationSearch('crm_item', '').data;
  expect(rows).toEqual([]);
  expect(
    resolvePick(
      selection,
      rows?.map((row) => ({ id: row.id, type: 'crm_deal', title: row.title })) ?? [],
      available,
    ),
  ).toBeUndefined();
});

it('keeps role refusals distinct from a missing provider', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { code: 'FORBIDDEN', message: 'No access' } }, { status: 403 }),
  );
  await expect(useIntegrationSearch('crm_item', '').data).rejects.toMatchObject({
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

it('drops the picked Pulse job on failure or a new billing refusal', () => {
  const job: { id: string; refusal: string | null } = { id: 'job-1', refusal: null };
  const refused = (row: { refusal: string | null }) => row.refusal !== null;
  expect(resolvePick(job, [job], refused)).toBe(job);
  expect(resolvePick(job, [], refused)).toBeUndefined();
  expect(resolvePick(job, [{ ...job, refusal: 'Linked elsewhere' }], refused)).toBeUndefined();
});

it.each([
  ['CRM records', (q: string) => useIntegrationSearch('crm_item', q).data],
  ['Pulse jobs', (q: string) => usePulseJobSearch(q, 'related', null, true).data],
] as const)('%s: A, then a denied B, then A never restores cached choices', async (kind, search) => {
  const data = kind === 'Pulse jobs' ? { available: true, jobs: [{ id: '1', number: 'J1' }] } : [selection];
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000 } } });
  const status = {
    crm: true,
    wms: true,
    targetTypes: ['crm_item', 'crm_account', 'core_customer', 'wms_order'],
  };
  client.setQueryData(qk.integrationStatus(), status);
  const fetch = vi
    .fn(async () =>
      Response.json({ error: { code: 'NOT_ENTITLED', message: 'Unavailable' } }, { status: 402 }),
    )
    .mockResolvedValueOnce(Response.json({ data }));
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
    expect(search('A')).toEqual(data);
    const whileSearchingB = search('B');
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    expect(search('B') ?? []).toEqual([]);
    expect(client.getQueryData(qk.integrationStatus())).toEqual(
      kind === 'CRM records'
        ? { ...status, crm: false, targetTypes: ['core_customer', 'wms_order'] }
        : status,
    );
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
});

it('only keeps a previously resolved display title during a background refresh', () => {
  const query = vi.mocked(useQuery);
  const data = [{ id: 'deal', type: 'crm_item', title: 'Spring' }];
  try {
    for (const [verified, error, expected] of [
      [false, false, undefined],
      [true, false, 'Spring'],
      [true, true, undefined],
    ] as const) {
      query.mockReturnValueOnce({
        data,
        isFetching: true,
        isError: error,
        isFetchedAfterMount: verified,
      } as ReturnType<typeof useQuery>);
      const result = useIntegrationSearch('crm_item', '');
      expect(result.data).toBeUndefined();
      expect(result.prefillTitle('deal')).toBe(expected);
      expect(result.prefillTitle('other')).toBeUndefined();
    }
  } finally {
    query.mockReset();
  }
});
