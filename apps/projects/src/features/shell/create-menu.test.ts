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

const { createMenu, createMenuFor, hasEditableProject } = await import('./create-menu');

const viewer = (
  rights: readonly OrgAction[],
  over: { readOnly?: boolean; automations?: boolean; editableProject?: boolean } = {},
) => ({
  can: (action: OrgAction) => rights.includes(action),
  readOnly: over.readOnly ?? false,
  automationsEnabled: over.automations ?? true,
  hasEditableProject: over.editableProject ?? true,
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

  it('offers nothing to a person without org rights who can add to no project', () => {
    expect(createMenuFor(viewer([], { editableProject: false }))).toEqual([]);
  });

  it('leaves task and build out for an admin of a workspace with no project to add to', () => {
    const items = createMenuFor(viewer(['project:create', 'workspace:manage'], { editableProject: false }));
    expect(ids(items)).toEqual(['project', 'program', 'form', 'automation', 'invite']);
  });

  it('asks for a project to add to on every entry that opens quick add, and on no other', () => {
    for (const item of createMenu()) {
      expect(item.needsEditableProject === true, item.id).toBe(item.target.kind === 'quick-add');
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

describe('hasEditableProject', () => {
  it('is true for an owner or an editor of a project that is not archived', () => {
    expect(hasEditableProject([{ role: 'commenter' }, { role: 'editor' }])).toBe(true);
    expect(hasEditableProject([{ role: 'owner', archivedAt: null }])).toBe(true);
  });

  it('is false for a person who only views or comments, or whose projects are archived', () => {
    expect(hasEditableProject([])).toBe(false);
    expect(hasEditableProject([{ role: 'viewer' }, { role: 'commenter' }, { role: null }])).toBe(false);
    expect(hasEditableProject([{ role: 'editor', archivedAt: '2026-01-01T00:00:00.000Z' }])).toBe(false);
  });

  it('keeps the entries while the project list is still loading', () => {
    expect(hasEditableProject(undefined)).toBe(true);
  });
});
