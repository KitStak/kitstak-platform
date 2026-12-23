/** DYN-13: the "Move to" list of the build menu holds only places the person may add a build to. */
import { describe, expect, it } from 'vitest';
import { programsToMoveTo, projectsToMoveTo } from './move-targets';

const program = (
  key: string,
  extra: Partial<{ canPlan: boolean; archivedAt: string; status: string }> = {},
) => ({
  key,
  canPlan: true,
  ...extra,
});

describe('programsToMoveTo', () => {
  it('leaves out a program the person may not plan builds in', () => {
    const list = [program('A'), program('B', { canPlan: false }), program('C')];
    expect(programsToMoveTo(list, 'A').map((p) => p.key)).toEqual(['C']);
  });

  it('leaves out the current program and archived ones', () => {
    const list = [
      program('A'),
      program('B', { archivedAt: '2026-01-01' }),
      program('C', { status: 'archived' }),
      program('D'),
    ];
    expect(programsToMoveTo(list, 'A').map((p) => p.key)).toEqual(['D']);
  });

  it('is empty until the list has loaded', () => {
    expect(programsToMoveTo(undefined, 'A')).toEqual([]);
  });
});

describe('projectsToMoveTo', () => {
  it('keeps only projects the person owns or edits, and no template, program or archived project', () => {
    const list = [
      { id: 1, role: 'owner' },
      { id: 2, role: 'editor' },
      { id: 3, role: 'viewer' },
      { id: 4, role: 'commenter' },
      { id: 5, role: null },
      { id: 6, role: 'owner', isTemplate: true },
      { id: 7, role: 'owner', kind: 'program' },
      { id: 8, role: 'editor', archivedAt: '2026-01-01' },
    ];
    expect(projectsToMoveTo(list).map((p) => p.id)).toEqual([1, 2]);
  });
});
