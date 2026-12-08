import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VIEW_TYPES } from '@/lib/constants';
import { routes } from '@/lib/routes';
import { frameLocation, frameTabs } from './project-tabs-model';
import { ViewSwitcher } from './view-switcher';

const noop = () => undefined;

describe('the project tab strip', () => {
  it('has one tab for all task views, next to the pages that are not views', () => {
    expect(frameTabs(true)).toEqual([
      'overview',
      'views',
      'cycles',
      'triage',
      'files',
      'activity',
      'settings',
    ]);
    expect(frameTabs(false)).not.toContain('settings');
    for (const view of VIEW_TYPES) expect(frameTabs(true)).not.toContain(view);
  });

  it('keeps every view URL: /p/OPS/<view> opens the switcher on that view', () => {
    for (const view of VIEW_TYPES) {
      expect(routes.projectTab('OPS', view)).toBe(`/p/OPS/${view}`);
      expect(frameLocation(view)).toEqual({ tab: 'views', view });
    }
    expect(frameLocation('')).toEqual({ tab: 'overview', view: null });
    expect(frameLocation('cycles')).toEqual({ tab: 'cycles', view: null });
    expect(frameLocation('settings')).toEqual({ tab: 'settings', view: null });
    expect(frameLocation('42')).toEqual({ tab: null, view: null });
  });
});

describe('ViewSwitcher', () => {
  it('shows the view on screen as the current tab, linked to its own URL', () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher projectKey="OPS" active="table" view="table" onPick={noop} />,
    );
    expect(html).toContain('data-testid="project-tab-views"');
    expect(html).toMatch(
      /<a[^>]*href="\/p\/OPS\/table"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/p\/OPS\/table"/,
    );
    expect(html).toContain('>Table<');
    expect(html).toContain('aria-label="Change view"');
  });

  it('off a view page, links to the last view used and is not the current tab', () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher projectKey="OPS" active={null} view="timeline" onPick={noop} />,
    );
    expect(html).toContain('href="/p/OPS/timeline"');
    expect(html).toContain('>Timeline<');
    expect(html).not.toContain('aria-current');
  });

  it('draws one tab, not one per view', () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher projectKey="OPS" active="board" view="board" onPick={noop} />,
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).not.toContain('>Calendar<');
  });
});
