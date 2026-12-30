// @vitest-environment jsdom
/** F-265: an entry typed on the floor tablet stays in the queue while the server is busy or failing. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KioskApp } from './kiosk-app';
import { loadQueue, storeQueue, type QueuedEntry } from './kiosk-client';

const TOKEN = 'tablet-link-0001';
const ENTRY: QueuedEntry = {
  clientRef: 'ref-1',
  jobId: 'job-1',
  jobLabel: 'J-1 Kits',
  workDate: '2026-12-30',
  unitsGood: '40',
  unitsScrap: '0',
  headcount: '2',
  hoursEach: '4',
  session: 'session-1',
  personName: 'Dana',
  savedAt: '2026-12-30T12:00:00.000Z',
};

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  storeQueue(TOKEN, [ENTRY]);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openWith(status: number, body: unknown) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetcher);
  const initial = {
    linkName: 'Line 1',
    siteName: 'Main',
    today: '2026-12-30',
    idleSeconds: 60,
    shiftHours: '8',
    people: [],
  };
  await act(async () => root.render(<KioskApp token={TOKEN} initial={initial} />));
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(fetcher).toHaveBeenCalledTimes(1);
}

describe('the queue of the floor tablet', () => {
  it('keeps an entry the server failed on, and sends it again with the same id', async () => {
    await openWith(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } });
    expect(loadQueue(TOKEN)).toEqual([ENTRY]);
    expect(host.textContent).toContain('1 saved on this tablet. Will send again soon.');
    expect(host.textContent).not.toContain('not accepted');
    const retry = vi.fn<(...call: Parameters<typeof fetch>) => Promise<Response>>(async () =>
      Response.json({ data: {} }),
    );
    vi.stubGlobal('fetch', retry);
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(JSON.parse(String(retry.mock.calls[0]![1]!.body))).toMatchObject({ clientRef: 'ref-1' });
    expect(loadQueue(TOKEN)).toEqual([]);
  });

  it('marks an entry the server will never take', async () => {
    await openWith(409, { error: { code: 'CONFLICT', message: 'This month is closed.' } });
    expect(loadQueue(TOKEN)).toEqual([{ ...ENTRY, failed: 'This month is closed.' }]);
    expect(host.textContent).toContain('This month is closed.');
  });
});
