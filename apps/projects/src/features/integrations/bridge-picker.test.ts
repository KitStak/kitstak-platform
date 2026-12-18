import { afterEach, expect, it, vi } from 'vitest';
import { currentPick as resolvePick } from './current-pick';
import { useIntegrationSearch } from '@/lib/hooks/use-data';

// Capture the hook's actual query function without mounting a browser or calling a provider.
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryFn }: { queryFn: () => Promise<unknown> }) => ({ data: queryFn() }),
  keepPreviousData: vi.fn(),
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
