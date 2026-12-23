import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ColumnDto, ItemDto } from '@/server/services/contracts/dto';
import { Cell } from './cell';

const column = {
  id: 'c1',
  key: 'stage',
  title: 'Stage',
  type: 'status',
  settings: {
    labels: [
      { id: 'done', title: 'Done', color: '#00c875' },
      { id: 'stuck', title: 'Stuck', color: '#e2445c' },
    ],
  },
} as unknown as ColumnDto;
const item = { id: 'i1', name: 'Initech', values: {}, computed: {} } as unknown as ItemDto;

const client = new QueryClient();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom runs no animations. Report one per state, so a closed picker stays mounted while it plays.
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = real(element, pseudo);
    return new Proxy(style, {
      get: (target, key) => {
        if (key === 'animationName') return `picker-${element.getAttribute('data-state')}`;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (editing: boolean) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Cell column={column} item={item} users={[]} onCommit={() => {}} editing={editing} />
      </QueryClientProvider>,
    ),
  );
const pickers = () => [...document.querySelectorAll('[data-testid="cell-editor-status"]')];

it('gives a picker reopened during the closing animation the focus', async () => {
  await render(true);
  expect(pickers()).toHaveLength(1);
  await render(false);
  expect(pickers(), 'the first picker is still closing').toHaveLength(1);
  (host.querySelector('[data-ks-cell]') as HTMLElement).focus();

  await render(true);
  expect(pickers()).toHaveLength(1);
  expect(pickers()[0]?.contains(document.activeElement)).toBe(true);
});
