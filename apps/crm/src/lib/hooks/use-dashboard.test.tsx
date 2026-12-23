import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/query-keys';
import { useDashboard } from './use-admin';

const get = vi.hoisted(() => vi.fn(async () => ({ name: 'Sales' })));
vi.mock('./org-context', () => ({ useApi: () => ({ dashboards: { get } }), useOrgId: () => 'o1' }));

function Name({ enabled }: { readonly enabled: boolean }) {
  return <p>{useDashboard('d1', { enabled }).data?.name}</p>;
}

it('keeps a dashboard on screen but does not refetch it once it is being deleted', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const client = new QueryClient();
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (enabled: boolean) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Name enabled={enabled} />
        </QueryClientProvider>,
      ),
    );
  const live = () => act(() => client.invalidateQueries({ queryKey: queryKeys.dashboard('o1', 'd1') }));

  await render(true);
  await live();
  expect(get).toHaveBeenCalledTimes(2);

  await render(false);
  await live();
  expect(get).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe('Sales');
  await act(async () => root.unmount());
});
