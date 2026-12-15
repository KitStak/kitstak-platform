import { afterEach, expect, it, vi } from 'vitest';
import { apiGet, apiGetPage, apiPath, apiPost } from './api-client';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps zero and false filters and passes through paging metadata', async () => {
  const path = apiPath('/orders', { page: 0, open: false, after: null });
  expect(path).toBe('/api/v1/orders?page=0&open=0');
  const payload = { data: [1], meta: { next: 2 } };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(payload)));
  await expect(apiGetPage(path)).resolves.toEqual(payload);
});

it('preserves safe field errors and reports a lost connection separately', async () => {
  const error = { code: 'VALIDATION', message: 'Check fields', fields: { name: 'Required' } };
  const request = vi.fn().mockResolvedValueOnce(Response.json({ error }, { status: 422 }));
  vi.stubGlobal('fetch', request);
  await expect(apiPost('/test', {})).rejects.toMatchObject({ ...error, status: 422 });
  request.mockRejectedValueOnce(new Error('offline'));
  await expect(apiGet('/test')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
});
