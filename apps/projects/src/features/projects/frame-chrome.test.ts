import { describe, expect, it } from 'vitest';
import { headerShowsMembers } from './frame-chrome';

describe('headerShowsMembers', () => {
  it('leaves the member avatars out on Overview, where the People panel lists them', () => {
    expect(headerShowsMembers('overview')).toBe(false);
  });

  it('keeps them on the other tabs', () => {
    for (const tab of [
      'board',
      'list',
      'table',
      'timeline',
      'calendar',
      'workload',
      'cycles',
      'triage',
      'files',
      'activity',
      'settings',
      null,
    ]) {
      expect(headerShowsMembers(tab)).toBe(true);
    }
  });
});
