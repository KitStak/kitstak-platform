import { describe, expect, it } from 'vitest';
import { PULSE_ROLES, canPulse, type PulseAction, type PulseRole } from '@/lib/permissions';
import { PALETTE_ACTIONS, paletteActionsFor } from './palette-actions';

const as = (role: PulseRole) =>
  paletteActionsFor((action) => canPulse(role, action)).map((action) => action.id);

describe('the command palette actions (DYN-13)', () => {
  it('offers an owner every action', () => {
    expect(as('owner')).toEqual(PALETTE_ACTIONS.map((action) => action.id));
  });

  it('offers nobody an action their role does not include', () => {
    for (const role of PULSE_ROLES)
      for (const action of paletteActionsFor((needed) => canPulse(role, needed)))
        if (action.needs) expect(canPulse(role, action.needs), `${role} ${action.id}`).toBe(true);
  });

  it('offers every role that can open Pulse at least the actions that change nothing', () => {
    for (const role of PULSE_ROLES.filter((name) => name !== 'none')) {
      expect(as(role), role).toContain('export');
      expect(as(role), role).toContain('getting-started');
    }
  });

  it('offers a viewer no action that changes data', () => {
    const viewer = as('viewer');
    for (const id of ['log-work', 'new-job', 'log-bulk', 'review-day', 'import', 'close-month'] as const)
      expect(viewer).not.toContain(id);
  });

  it('offers a person with no access nothing', () => {
    expect(as('none')).toEqual([]);
  });

  it('follows grants, not the role name', () => {
    const grants: PulseAction[] = ['pulse:read', 'day:review'];
    const ids = paletteActionsFor((action) => grants.includes(action)).map((action) => action.id);
    expect(ids).toEqual(['review-day', 'export', 'wall', 'getting-started']);
  });

  it('gives every action a label, a place to go and its own id', () => {
    expect(new Set(PALETTE_ACTIONS.map((action) => action.id)).size).toBe(PALETTE_ACTIONS.length);
    for (const action of PALETTE_ACTIONS) {
      expect(action.label.length).toBeGreaterThan(0);
      expect(action.href.startsWith('/')).toBe(true);
    }
  });
});
