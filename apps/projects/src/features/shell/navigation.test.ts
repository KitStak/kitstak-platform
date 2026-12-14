import { describe, expect, it } from 'vitest';
import { canCreateProject, matchesPage, navigation, shortcut, sidebarPages } from './navigation';

describe('Projects navigation', () => {
  it('uses unique keys and targets on all surfaces', () => {
    const pages = navigation();
    expect(new Set(pages.map((p) => p.value)).size).toBe(pages.length);
    for (const p of pages) {
      if (p.chord) expect(shortcut(p.chord.toLowerCase())).toBe(p.href);
      expect(pages.filter((other) => matchesPage(other.href, p.href))).toEqual([p]);
    }
    expect(shortcut('z')).toBeUndefined();
    expect(matchesPage('/goals', '/goals-old')).toBe(false);
    expect(matchesPage('/projects', '/projects/QA')).toBe(true);
    expect(matchesPage('/programs', '/programs/today/2026-01-01')).toBe(false);
  });
  it('preserves directory and floor availability and sidebar placement', () => {
    expect(sidebarPages(0, navigation(true, true)).primary.map((p) => p.value)).toEqual([
      'home',
      'my-work',
      'inbox',
      'projects',
      'programs',
    ]);
    expect(sidebarPages(1, navigation(false, true)).primary.at(-1)?.value).toBe('floor-today-page');
    expect(sidebarPages(1, navigation(false, false)).primary.at(-1)?.value).toBe('projects');
    expect(sidebarPages(1).secondary.map((p) => p.value)).toEqual([
      'goals',
      'dashboards',
      'automations',
      'templates',
      'forms',
    ]);
    expect(sidebarPages(1).settings.value).toBe('settings');
  });
  it('requires both write access and permission to offer creation', () => {
    expect(canCreateProject(false, false)).toBe(false);
    expect(canCreateProject(true, true)).toBe(false);
    expect(canCreateProject(true, false)).toBe(true);
  });
});
