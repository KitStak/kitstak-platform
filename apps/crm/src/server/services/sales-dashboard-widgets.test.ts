import { describe, expect, it } from 'vitest';
import { salesDashboardWidgets } from './sales-dashboard-widgets';

const COLUMNS = 12;

describe('salesDashboardWidgets', () => {
  const widgets = salesDashboardWidgets({ deals: 'd', leads: 'l', activities: 'a' });

  it('fills the grid: no widget overlaps another and no cell is left blank', () => {
    const covered = new Map<string, number>();
    for (const widget of widgets) {
      for (let x = widget.x; x < widget.x + widget.w; x += 1) {
        for (let y = widget.y; y < widget.y + widget.h; y += 1)
          covered.set(`${x}:${y}`, (covered.get(`${x}:${y}`) ?? 0) + 1);
      }
    }
    const height = Math.max(...widgets.map((widget) => widget.y + widget.h));
    expect(covered.size).toBe(COLUMNS * height);
    expect([...covered.values()].every((count) => count === 1)).toBe(true);
  });

  it('leaves lost deals out of the funnel (KS-07)', () => {
    const funnel = widgets.find((widget) => widget.type === 'funnel');
    expect(funnel?.config).toMatchObject({ excludeLabelIds: ['lost'] });
  });

  it('shows the stages once', () => {
    const byStage = widgets.filter(
      (widget) => 'groupByColumnKey' in widget.config && widget.config.groupByColumnKey === 'stage',
    );
    expect(byStage.map((widget) => widget.type)).toEqual(['funnel']);
  });
});
