import { describe, expect, it } from 'vitest';
import { CREW_ROLES, canCrew, type CrewAction, type CrewRole } from '@/lib/permissions';
import { PALETTE_ACTIONS, paletteActionsFor } from './palette-actions';

const as = (role: CrewRole) =>
  paletteActionsFor((action) => canCrew(role, action)).map((action) => action.id);

describe('the command palette actions (DYN-13)', () => {
  it('offers an owner every action', () => {
    expect(as('owner')).toEqual(PALETTE_ACTIONS.map((action) => action.id));
  });

  it('offers nobody an action their role does not include', () => {
    for (const role of CREW_ROLES)
      for (const action of paletteActionsFor((needed) => canCrew(role, needed)))
        if (action.needs) expect(canCrew(role, action.needs), `${role} ${action.id}`).toBe(true);
  });

  it('offers a viewer the two actions that change nothing, and no more', () => {
    const viewer = as('viewer');
    expect(viewer).toContain('today');
    expect(viewer).toContain('welcome');
    for (const id of ['add-person', 'kiosk-link', 'approve-week', 'fix-time', 'payroll-export'] as const)
      expect(viewer).not.toContain(id);
  });

  it('offers a person with no access nothing', () => {
    expect(as('none')).toEqual([]);
  });

  it('follows grants, not the role name', () => {
    const grants: CrewAction[] = ['crew:read', 'punch:edit'];
    const ids = paletteActionsFor((action) => grants.includes(action)).map((action) => action.id);
    expect(ids).toEqual(['today', 'fix-time', 'welcome']);
  });

  it('gives every action a label, a place to go and its own id', () => {
    expect(new Set(PALETTE_ACTIONS.map((action) => action.id)).size).toBe(PALETTE_ACTIONS.length);
    for (const action of PALETTE_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.href.startsWith('/')).toBe(true);
    }
  });
});
