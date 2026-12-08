// @vitest-environment jsdom
/**
 * F-42: bulk labels open as one merged file in a tab opened inside the click, so the browser
 * never blocks it ("100 label files are ready" pop-up blocked).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  isApiError: () => false,
}));

const { openLabelsWhenReady } = await import('@/components/orders/orders-client');

interface FakeTab {
  opener: unknown;
  closed: boolean;
  location: { href: string };
  document: { title: string; body: { textContent: string } };
  close: () => void;
}

let tab: FakeTab;
let open: ReturnType<typeof vi.fn>;
beforeEach(() => {
  tab = {
    opener: {},
    closed: false,
    location: { href: '' },
    document: { title: '', body: { textContent: '' } },
    close() {
      this.closed = true;
    },
  };
  open = vi.fn(() => tab);
  vi.stubGlobal('open', open);
  apiFetch.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('openLabelsWhenReady', () => {
  it('opens the tab before the labels exist, then shows one merged file', async () => {
    let finish: (v: { fileIds: string[] }) => void = () => undefined;
    const pending = openLabelsWhenReady(
      () =>
        new Promise<{ fileIds: string[] }>((resolve) => {
          finish = resolve;
        }),
    );
    // Inside the click: the tab is already open while the request runs.
    expect(open).toHaveBeenCalledTimes(1);
    apiFetch.mockResolvedValue({ fileId: 'merged', count: 3, format: 'PDF' });
    finish({ fileIds: ['a', 'b', 'c'] });
    await pending;
    expect(apiFetch).toHaveBeenCalledWith('/api/files/merge-labels', {
      method: 'POST',
      body: { ids: ['a', 'b', 'c'] },
    });
    expect(tab.location.href).toBe('/api/files/merged?inline=1');
    expect(tab.closed).toBe(false);
  });

  it('shows a single label without a merge', async () => {
    await openLabelsWhenReady(async () => ({ fileIds: ['only'] }));
    expect(apiFetch).not.toHaveBeenCalled();
    expect(tab.location.href).toBe('/api/files/only?inline=1');
  });

  it('closes the tab when no label came back or the request failed', async () => {
    await openLabelsWhenReady(async () => ({ fileIds: [] }));
    expect(tab.closed).toBe(true);
    tab.closed = false;
    await expect(
      openLabelsWhenReady(async () => {
        throw new Error('carrier down');
      }),
    ).rejects.toThrow('carrier down');
    expect(tab.closed).toBe(true);
  });

  it('falls back to the first label when the merge fails', async () => {
    apiFetch.mockRejectedValue(new Error('mixed formats'));
    await openLabelsWhenReady(async () => ({ fileIds: ['a', 'b'] }));
    expect(tab.location.href).toBe('/api/files/a?inline=1');
  });
});
