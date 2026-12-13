// T-08: Crew's actions come from the central role templates. The minimum roles of the action table and the
// server check through `authorize()` must agree with them; the golden snapshot in @kitstak/permissions pins that
// no role changed.
import { describe, expect, it } from 'vitest';
import { crewRoleAtLeast } from '@kitstak/crew-bridge';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewAssignments } from '@kitstak/crew-bridge/permissions';
import { canCrew, CREW_ACTION_MIN, CREW_ROLES, type CrewAction } from './permissions';

const actions = Object.keys(CREW_ACTION_MIN) as CrewAction[];
const reader = { orgId: 'org', userId: 'user' };

describe('Crew roles through the central model', () => {
  it.each(CREW_ROLES)(
    '%s holds exactly the actions its minimum role allows, on the client and the server',
    (role) => {
      for (const action of actions) {
        const expected = role !== 'none' && crewRoleAtLeast(role, CREW_ACTION_MIN[action]);
        expect(canCrew(role, action), action).toBe(expected);
        expect(crewAllows(reader, { role, siteIds: null, linkedPersonId: null }, action), action).toBe(
          expected,
        );
      }
    },
  );

  it('gives self rights to a linked login whatever its role, and to nobody else', () => {
    expect(crewAllows(reader, { role: 'none', siteIds: null, linkedPersonId: 'p1' }, 'self:clock')).toBe(
      true,
    );
    expect(crewAllows(reader, { role: 'owner', siteIds: null, linkedPersonId: null }, 'self:clock')).toBe(
      false,
    );
  });

  it('writes a supervisor tied to sites with those sites, and everyone else with all sites (PR-6)', () => {
    expect(crewAssignments({ role: 'supervisor', siteIds: ['a'], linkedPersonId: null })[0]?.scopes).toEqual({
      site: ['a'],
    });
    expect(crewAssignments({ role: 'supervisor', siteIds: null, linkedPersonId: null })[0]?.scopes).toEqual({
      site: 'all',
    });
    expect(crewAssignments({ role: 'none', siteIds: null, linkedPersonId: null })).toEqual([]);
  });
});
