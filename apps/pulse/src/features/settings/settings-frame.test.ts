import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

import { SETTINGS_SECTIONS, settingsSectionHref } from './settings-frame';

describe('settings navigation', () => {
  it('lists every section once, with one address each', () => {
    const hrefs = SETTINGS_SECTIONS.map(settingsSectionHref);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(new Set(SETTINGS_SECTIONS.map((section) => section.title)).size).toBe(SETTINGS_SECTIONS.length);
  });

  it('holds the sections that have their own page, so no second tab strip is needed', () => {
    const own = SETTINGS_SECTIONS.filter((section) => section.href).map((section) => [
      section.id,
      settingsSectionHref(section),
    ]);
    expect(own).toEqual([
      ['close', '/settings/close'],
      ['apps', '/settings/apps'],
      ['audit', '/settings/audit'],
    ]);
    expect(settingsSectionHref(SETTINGS_SECTIONS[0]!)).toBe('/settings?section=general');
  });
});
