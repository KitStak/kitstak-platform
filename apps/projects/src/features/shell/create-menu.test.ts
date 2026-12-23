/**
 * The create menu is one list filtered by right, feature and plan (DYN-16). These cases pin what
 * each kind of person is offered.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OrgAction } from '@/lib/permissions';

const live = vi.hoisted(() => ({ build: true, program: '/programs/new' as string | null }));
vi.mock('@/features/programs/kit/live-pages', () => ({
  newBuildLive: () => live.build,
  newProgramHref: () => live.program,
}));

const { createMenu, createMenuFor, hasBuildPlace, hasTaskPlace } = await import('./create-menu');

const viewer = (
  rights: readonly OrgAction[],
  over: { readOnly?: boolean; automations?: boolean; task?: boolean; build?: boolean } = {},
) => ({
  can: (action: OrgAction) => rights.includes(action),
  readOnly: over.readOnly ?? false,
  automationsEnabled: over.automations ?? true,
  canAddTask: over.task ?? true,
  canAddBuild: over.build ?? true,
});
const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

describe('createMenuFor', () => {
  it('offers an admin everything, in menu order', () => {
    expect(ids(createMenuFor(viewer(['project:create', 'workspace:manage'])))).toEqual([
      'task',
      'build',
      'project',
      'program',
      'form',
      'automation',
      'invite',
    ]);
  });

  it('offers a person without org rights who edits a project only task and build', () => {
    expect(ids(createMenuFor(viewer([])))).toEqual(['task', 'build']);
  });

  it('offers nothing to a person without org rights who has no place to add to', () => {
    expect(createMenuFor(viewer([], { task: false, build: false }))).toEqual([]);
  });

  it('offers New build alone to a person who can plan in a program but edits no project', () => {
    expect(ids(createMenuFor(viewer([], { task: false })))).toEqual(['build']);
  });

  it('offers New task alone when the build form has no place to offer', () => {
    expect(ids(createMenuFor(viewer([], { build: false })))).toEqual(['task']);
  });

  it('leaves task and build out for an admin of a workspace with no place to add to', () => {
    const items = createMenuFor(
      viewer(['project:create', 'workspace:manage'], { task: false, build: false }),
    );
    expect(ids(items)).toEqual(['project', 'program', 'form', 'automation', 'invite']);
  });

  it('asks for a place to add to on every entry that opens quick add, and on no other', () => {
    for (const item of createMenu()) {
      const mode = item.target.kind === 'quick-add' ? (item.target.mode ?? 'task') : undefined;
      expect(item.needsPlace, item.id).toBe(mode);
    }
  });

  it('offers a project creator the create pages but not Invite people', () => {
    expect(ids(createMenuFor(viewer(['project:create'])))).toEqual([
      'task',
      'build',
      'project',
      'program',
      'form',
      'automation',
    ]);
  });

  it('hides New automation when automations are off for the workspace', () => {
    const items = createMenuFor(viewer(['project:create'], { automations: false }));
    expect(ids(items)).not.toContain('automation');
    expect(ids(items)).toContain('form');
  });

  it('hides the create pages on a view only plan, whatever the role', () => {
    const items = createMenuFor(viewer(['project:create', 'workspace:manage'], { readOnly: true }));
    expect(ids(items)).toEqual(['task', 'build', 'invite']);
  });

  it('leaves out New build and New program until their forms exist', () => {
    live.build = false;
    live.program = null;
    try {
      expect(ids(createMenuFor(viewer(['project:create'])))).toEqual([
        'task',
        'project',
        'form',
        'automation',
      ]);
    } finally {
      live.build = true;
      live.program = '/programs/new';
    }
  });
});

describe('createMenu', () => {
  const items = createMenu();

  it('gives every entry its own id and test id', () => {
    expect(new Set(ids(items)).size).toBe(items.length);
    expect(new Set(items.map((item) => item.testId)).size).toBe(items.length);
  });

  it('gates every entry that opens a create page by right and by plan', () => {
    for (const item of items.filter((entry) => entry.target.kind === 'page')) {
      expect(item.needs, item.id).toBe('project:create');
      expect(item.plan, item.id).toBe('full');
    }
  });

  it('keeps each group in one run so the separators never repeat a group', () => {
    const runs = items.map((item) => item.group).filter((group, index, all) => group !== all[index - 1]);
    expect(new Set(runs).size).toBe(runs.length);
  });
});

describe('hasTaskPlace', () => {
  it('is true for an owner or an editor of a project that is not archived', () => {
    expect(hasTaskPlace([{ role: 'commenter' }, { role: 'editor' }])).toBe(true);
    expect(hasTaskPlace([{ role: 'owner', archivedAt: null }])).toBe(true);
  });

  it('is false for a person who only views or comments, or whose projects are archived', () => {
    expect(hasTaskPlace([])).toBe(false);
    expect(hasTaskPlace([{ role: 'viewer' }, { role: 'commenter' }, { role: null }])).toBe(false);
    expect(hasTaskPlace([{ role: 'editor', archivedAt: '2026-01-01T00:00:00.000Z' }])).toBe(false);
  });

  it('keeps the entry while the project list is still loading', () => {
    expect(hasTaskPlace(undefined)).toBe(true);
  });
});

describe('hasBuildPlace', () => {
  it('is true with a program the person may plan builds in, whatever the projects', () => {
    expect(hasBuildPlace([], [{ canPlan: true, archivedAt: null }])).toBe(true);
    expect(hasBuildPlace([{ role: 'commenter' }], [{ canPlan: true }])).toBe(true);
  });

  it('is true with a plain project the person can add to', () => {
    expect(hasBuildPlace([{ role: 'editor', kind: 'project', isTemplate: false }], [])).toBe(true);
  });

  it('is false when the only project to add to is a template or a program, as in the build form', () => {
    expect(hasBuildPlace([{ role: 'owner', isTemplate: true }], [])).toBe(false);
    expect(hasBuildPlace([{ role: 'owner', kind: 'program' }], [])).toBe(false);
  });

  it('is false for a person who sees programs but may not plan builds in any', () => {
    expect(hasBuildPlace([{ role: 'commenter' }], [{ canPlan: false }, { canPlan: false }])).toBe(false);
  });

  it('is false with only archived programs and no project to add to', () => {
    const archived = { canPlan: true, archivedAt: '2026-01-01T00:00:00.000Z' };
    expect(hasBuildPlace([{ role: 'commenter' }], [archived])).toBe(false);
  });

  it('keeps the entry while either list is still loading', () => {
    expect(hasBuildPlace(undefined, [])).toBe(true);
    expect(hasBuildPlace([], undefined)).toBe(true);
  });
});
