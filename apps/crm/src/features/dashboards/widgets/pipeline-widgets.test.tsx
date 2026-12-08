import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui';
import { parseWidgetSettings, type InsightDto } from '@/server/services/contracts/dashboard-insights';
import { FunnelWidget } from './pipeline-widgets';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom has no ResizeObserver; the widget only needs it to exist.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const insight = {
  kind: 'funnel',
  total: 0,
  itemCount: 5,
  comparison: null,
  sparkline: [],
  series: [
    { key: 'lead', label: 'Lead', count: 5, value: 0, stack: { current: 1 }, conversion: null },
    { key: 'won', label: 'Won', count: 2, value: 0, stack: { current: 2 }, conversion: 0.4, isDone: true },
  ],
  stacks: [],
  boards: [],
  valueColumn: null,
  doneRatio: null,
  forecast: [],
  workload: null,
  rows: [],
  rowsTruncated: false,
  columns: [],
  tableKeys: [],
  groups: [],
  users: [],
  unconfigured: false,
  generatedAt: '2026-12-08T00:00:00.000Z',
} as unknown as InsightDto;

describe('FunnelWidget (F-43)', () => {
  it('labels the big cumulative number "Reached this stage" and keeps the here now line', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <FunnelWidget
            insight={insight}
            settings={parseWidgetSettings({ groupByColumnKey: 'stage' })}
            filtered={false}
            orgSlug="acme"
            title="Pipeline by stage"
            editable={false}
          />
        </TooltipProvider>,
      ),
    );
    expect(host.querySelector('[data-testid="funnel-reached-label"]')?.textContent).toBe(
      'Reached this stage',
    );
    const now = [...host.querySelectorAll('[data-testid="funnel-stage-now"]')].map(
      (node) => node.textContent,
    );
    expect(now).toEqual(['1 here now', '2 here now']);
    const bars = [...host.querySelectorAll('[aria-label^="Lead:"], [aria-label^="Won:"]')].map((node) =>
      node.getAttribute('aria-label'),
    );
    expect(bars).toEqual(['Lead: 5 reached this stage, 1 here now', 'Won: 2 reached this stage, 2 here now']);
  });
});
