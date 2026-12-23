/**
 * DYN-16: a door to quick add that names no project opens the form only for a person who has a
 * project to add to. Everyone else is told why.
 */
import { describe, expect, it, vi } from 'vitest';
import { hasTaskPlace } from './create-menu';
import { NO_TASK_PLACE, requestTaskQuickAdd } from './quick-add-doors';

describe('requestTaskQuickAdd', () => {
  it('opens the form for a person with a project to add to', () => {
    const open = vi.fn();
    const tell = vi.fn();
    expect(requestTaskQuickAdd(true, open, tell)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(tell).not.toHaveBeenCalled();
  });

  it('tells a person with no project to add to why, and opens nothing', () => {
    const open = vi.fn();
    const tell = vi.fn();
    expect(requestTaskQuickAdd(false, open, tell)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(tell).toHaveBeenCalledWith(NO_TASK_PLACE.title, NO_TASK_PLACE.detail);
  });

  it('follows the rule of the create menu: a viewer of every project has no place', () => {
    const open = vi.fn();
    const viewerOnly = [{ role: 'viewer' }, { role: 'commenter' }, { role: 'owner', archivedAt: 'x' }];
    requestTaskQuickAdd(hasTaskPlace(viewerOnly), open, vi.fn());
    expect(open).not.toHaveBeenCalled();
    requestTaskQuickAdd(hasTaskPlace([...viewerOnly, { role: 'editor' }]), open, vi.fn());
    expect(open).toHaveBeenCalledTimes(1);
  });
});
