import { describe, expect, it } from 'vitest';
import {
  barSegments,
  claimCelebration,
  formatDueLabel,
  formatRelativeTime,
  greetingFor,
  guideMode,
  homeTemplateOffers,
  newBoardMode,
  pluralize,
  proportions,
  showWorkSection,
  unusedTemplates,
} from './format';

describe('homeTemplateOffers (F-39)', () => {
  const templates = [
    { name: 'Deals', kind: 'deals', category: 'crm' },
    { name: 'Hiring', kind: 'custom', category: 'work' },
    { name: 'Blank', kind: 'custom', category: 'blank' },
  ];

  it('offers templates to an org with no boards', () => {
    expect(homeTemplateOffers(templates, []).map((template) => template.name)).toEqual(['Deals', 'Hiring']);
  });

  it('offers nothing once any board exists', () => {
    expect(homeTemplateOffers(templates, [{ name: 'Deals', kind: 'deals' }])).toEqual([]);
  });
});

describe('barSegments (F-39)', () => {
  it('leaves groups with nothing in them off the bar', () => {
    const segments = barSegments([
      { title: 'Open', count: 3 },
      { title: 'Empty', count: 0 },
      { title: 'Done', count: 1 },
    ]);
    expect(segments.map((segment) => segment.group.title)).toEqual(['Open', 'Done']);
    expect(segments.map((segment) => segment.width)).toEqual([75, 25]);
  });

  it('draws no bar when every group is empty', () => {
    expect(barSegments([{ title: 'Empty', count: 0 }])).toEqual([]);
  });
});

describe('showWorkSection (F-39)', () => {
  const base = { loading: false, error: false, workCount: 0, updateCount: 0 };

  it('collapses an empty work list when updates fill the column', () => {
    expect(showWorkSection({ ...base, updateCount: 2 })).toBe(false);
  });

  it('keeps the empty note when the main column would be blank', () => {
    expect(showWorkSection(base)).toBe(true);
  });

  it('always shows work, loading and errors', () => {
    expect(showWorkSection({ ...base, workCount: 1, updateCount: 2 })).toBe(true);
    expect(showWorkSection({ ...base, loading: true, updateCount: 2 })).toBe(true);
    expect(showWorkSection({ ...base, error: true, updateCount: 2 })).toBe(true);
  });
});

describe('claimCelebration (F-39)', () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    };
  }

  it('shows "All set" once per viewer, then never again', () => {
    const storage = memoryStorage();
    expect(claimCelebration(storage, 'u1')).toBe(true);
    expect(claimCelebration(storage, 'u1')).toBe(false);
    expect(claimCelebration(storage, 'u2')).toBe(true);
  });

  it('shows it when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => undefined,
    };
    expect(claimCelebration(blocked, 'u1')).toBe(true);
    expect(claimCelebration(null, 'u1')).toBe(true);
  });
});

describe('greetingFor', () => {
  it('returns a greeting for each part of the day', () => {
    expect(greetingFor(new Date(2026, 0, 1, 8))).toBe('Good morning');
    expect(greetingFor(new Date(2026, 0, 1, 13))).toBe('Good afternoon');
    expect(greetingFor(new Date(2026, 0, 1, 21))).toBe('Good evening');
  });
});

describe('formatRelativeTime', () => {
  const now = new Date('2026-11-05T12:00:00Z');
  it('formats recent times compactly', () => {
    expect(formatRelativeTime('2026-11-05T11:59:30Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-11-05T11:55:00Z', now)).toBe('5m ago');
    expect(formatRelativeTime('2026-11-05T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelativeTime('2026-11-03T12:00:00Z', now)).toBe('2d ago');
  });
  it('returns an empty string for invalid input', () => {
    expect(formatRelativeTime('not-a-date', now)).toBe('');
  });
});

describe('home formatters', () => {
  it('labels due dates relative to today', () => {
    expect(formatDueLabel('2026-11-05', '2026-11-05')).toEqual({ text: 'Today', tone: 'today' });
    expect(formatDueLabel('2026-11-06', '2026-11-05')).toEqual({ text: 'Tomorrow', tone: 'soon' });
    expect(formatDueLabel('2026-11-04', '2026-11-05')).toEqual({ text: 'Yesterday', tone: 'overdue' });
    expect(formatDueLabel('2026-10-20', '2026-11-05').tone).toBe('overdue');
  });
  it('splits proportions to 100', () => {
    expect(proportions([1, 1, 1]).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
    expect(proportions([0, 0])).toEqual([0, 0]);
    expect(proportions([3, 1])).toEqual([75, 25]);
  });
  it('pluralizes terminology', () => {
    expect(pluralize('deal', 2)).toBe('deals');
    expect(pluralize('activity', 3)).toBe('activities');
    expect(pluralize('deal', 1)).toBe('deal');
    expect(pluralize('box', 2)).toBe('boxes');
  });
});

describe('unusedTemplates', () => {
  const templates = [
    { name: 'Deals', kind: 'deals', category: 'crm' },
    { name: 'Projects', kind: 'custom', category: 'work' },
    { name: 'Hiring', kind: 'custom', category: 'work' },
    { name: 'Blank', kind: 'custom', category: 'blank' },
  ];

  it('leaves out boards the org already has, by kind or by name', () => {
    const boards = [
      { name: 'Pipeline 2026', kind: 'deals' },
      { name: 'projects ', kind: 'custom' },
    ];
    expect(unusedTemplates(templates, boards).map((template) => template.name)).toEqual(['Hiring']);
  });

  it('offers everything but the blank board to a new org', () => {
    expect(unusedTemplates(templates, []).map((template) => template.name)).toEqual([
      'Deals',
      'Projects',
      'Hiring',
    ]);
  });
});

describe('guideMode (F-39 follow-up)', () => {
  const base = { visible: true, allDone: false, celebrate: false, requested: false };

  it('shows the finished checklist when Help asks for a complete guide', () => {
    expect(guideMode({ ...base, allDone: true, requested: true })).toBe('finished');
    expect(guideMode({ ...base, visible: false, allDone: true, requested: true })).toBe('finished');
  });

  it('shows the checklist when Help asks for an unfinished or dismissed guide', () => {
    expect(guideMode({ ...base, visible: false, requested: true })).toBe('checklist');
  });

  it('keeps normal Home quiet once the guide is complete', () => {
    expect(guideMode({ ...base, allDone: true })).toBe('hidden');
    expect(guideMode({ ...base, allDone: true, celebrate: true })).toBe('celebrate');
    expect(guideMode({ ...base, visible: false })).toBe('hidden');
    expect(guideMode(base)).toBe('checklist');
  });
});

describe('newBoardMode (T-26)', () => {
  const base = { workspaceId: null, workspacesLoaded: true, canCreateWorkspace: false };

  it('opens the board dialog when a workspace is known', () => {
    expect(newBoardMode({ ...base, workspaceId: 'ws-1' })).toBe('open');
  });

  it('waits only while the workspace list is loading', () => {
    expect(newBoardMode({ ...base, workspacesLoaded: false })).toBe('wait');
    expect(newBoardMode({ ...base, workspacesLoaded: false, canCreateWorkspace: true })).toBe('wait');
  });

  it('never waits for a workspace that is not coming', () => {
    expect(newBoardMode({ ...base, canCreateWorkspace: true })).toBe('create_workspace');
    expect(newBoardMode(base)).toBe('ask_admin');
  });
});
