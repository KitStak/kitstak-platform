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

const { createMenu, createMenuFor } = await import('./create-menu');

const viewer = (rights: readonly OrgAction[], over: { readOnly?: boolean; automations?: boolean } = {}) => ({
  can: (action: OrgAction) => rights.includes(action),
  readOnly: over.readOnly ?? false,
  automationsEnabled: over.automations ?? true,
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

  it('offers a person without rights only task and build', () => {
    expect(ids(createMenuFor(viewer([])))).toEqual(['task', 'build']);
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
