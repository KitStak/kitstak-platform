import { describe, expect, it } from 'vitest';
import { pickSiteLink } from './site-link';

const rows = [
  { id: 'a', code: 'MAIN', name: 'Main warehouse' },
  { id: 'b', code: 'T1', name: 'Team 1' },
];

describe('pickSiteLink', () => {
  it('matches on code first, ignoring case', () => {
    expect(pickSiteLink({ code: 't1', name: 'Other' }, rows, new Set(), 2)?.id).toBe('b');
  });

  it('falls back to the same name when the codes differ', () => {
    expect(pickSiteLink({ code: 'TEAM1', name: ' team 1 ' }, rows, new Set(), 2)?.id).toBe('b');
  });

  it('pairs the only unlinked site with the only open row', () => {
    expect(pickSiteLink({ code: 'X', name: 'Somewhere' }, rows, new Set(['a']), 1)?.id).toBe('b');
  });

  it('does not guess when there is more than one choice', () => {
    expect(pickSiteLink({ code: 'X', name: 'Somewhere' }, rows, new Set(), 1)).toBeUndefined();
    expect(pickSiteLink({ code: 'X', name: 'Somewhere' }, rows, new Set(['a']), 2)).toBeUndefined();
  });

  it('never reuses a row another site already took', () => {
    expect(pickSiteLink({ code: 'T1', name: 'Team 1' }, rows, new Set(['b']), 2)).toBeUndefined();
  });
});
