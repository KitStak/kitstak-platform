import { describe, expect, it } from 'vitest';
import { navigation } from '../src/navigation';

const apps = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;

describe('request-specific navigation', () => {
  it('matches every three-state plan, including view-only destinations and the any-of Ask capability', () => {
    const levels = ['locked', 'full', 'read_only'] as const;
    for (let n = 0; n < 3 ** apps.length; n++) {
      const access = Object.fromEntries(apps.map((a, i) => [a, levels[Math.floor(n / 3 ** i) % 3]!]));
      const visible = navigation('test', access, new Set());
      expect(apps.filter(visible.app)).toEqual(apps.filter((a) => access[a] !== 'locked'));
      expect(visible.ask).toEqual(['pulse', 'ledger'].filter((a) => access[a] !== 'locked'));
    }
  });
  it.each(apps)('honors %s.app separately from integration settings', (app) => {
    const access = Object.fromEntries(apps.map((a) => [a, 'full' as const]));
    const visible = navigation(
      'test',
      access,
      new Set([`${app}.app`, 'crm.projects.tasks', 'ledger.pulse.close']),
    );
    expect(apps.filter(visible.app)).toEqual(apps.filter((a) => a !== app));
    expect(visible.ask).not.toContain(app);
    expect(navigation('other', access, new Set()).app(app)).toBe(true);
  });
  it('keeps Portal controls independent', () => {
    const access = { pulse: 'read_only' } as const;
    expect(navigation('test', access, new Set(['portal.launcher', 'portal.setup_guide']))).toMatchObject({
      launcher: false,
      setup: false,
      search: true,
      ask: ['pulse'],
    });
    expect(navigation('test', access, new Set(['portal.search', 'portal.ask']))).toMatchObject({
      launcher: true,
      setup: true,
      search: false,
      ask: [],
    });
  });
});

it('keeps Projects actions separate from app visibility and hides writes in view only', () => {
  const full = navigation('one', { projects: 'full' }, new Set(['projects.automations']));
  expect(full.app('projects')).toBe(true);
  expect(full.nativeFeatures('projects')).toEqual(['projects.custom_fields.manage']);
  expect(navigation('one', { projects: 'read_only' }, new Set()).nativeFeatures('projects')).toEqual([]);
  expect(navigation('two', { projects: 'full' }, new Set()).nativeFeatures('projects')).toContain(
    'projects.automations',
  );
});
