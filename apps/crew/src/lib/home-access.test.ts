/**
 * DYN-14: Home shows "Hours this week" of a site only to a reader whose role includes that site's
 * time cards. `seesSiteHours` decides, `readHome` skips the read, and the page leaves the tile out.
 */
import { describe, expect, it } from 'vitest';
import {
  CREW_ROLES,
  NO_CREW_ACCESS,
  projectCrewAccess,
  resolveRole,
  type CrewAccess,
  type CrewRole,
} from '@kitstak/crew-bridge';
import { CREW_TEMPLATES } from '@kitstak/crew-bridge/permissions';
import { HOME_SITE_TILES, homeSiteTiles, seesSiteHours } from './home-access';

const NORTH = '11111111-1111-4111-8111-111111111111';
const SOUTH = '22222222-2222-4222-8222-222222222222';

const READER = {
  orgId: '33333333-3333-4333-8333-333333333333',
  userId: '44444444-4444-4444-8444-444444444444',
};

const withRole = (role: CrewRole, siteIds: readonly string[] | null = null): CrewAccess =>
  resolveRole({ explicit: { role, siteIds }, orgRole: 'member', defaultMemberRole: 'none' });

const template = (id: string) => {
  const found = CREW_TEMPLATES.find((entry) => entry.id === id);
  if (!found) throw new Error('Unknown template ' + id);
  return found;
};

/** The same person through Core role assignments: a template or a custom role, with its sites. */
const granted = (
  ...grants: {
    readonly role: string;
    readonly permissions: readonly string[];
    readonly sites: 'all' | readonly string[];
  }[]
): CrewAccess =>
  projectCrewAccess(
    NO_CREW_ACCESS,
    grants.map((grant) => ({
      app: 'crew' as const,
      role: grant.role,
      permissions: grant.permissions,
      scopes: { site: grant.sites },
    })),
  );

describe('seesSiteHours', () => {
  it('gives the hours to every role that gets time cards, and to no other', () => {
    const seen = CREW_ROLES.filter((role) => seesSiteHours(READER, withRole(role), NORTH));
    expect(seen).toEqual(['owner', 'admin', 'payroll', 'supervisor', 'lead']);
  });

  it('keeps the hours from a viewer and from a person with no role', () => {
    expect(seesSiteHours(READER, withRole('viewer'), NORTH)).toBe(false);
    expect(seesSiteHours(READER, withRole('none'), NORTH)).toBe(false);
    expect(seesSiteHours(READER, NO_CREW_ACCESS, NORTH)).toBe(false);
  });

  it('gives a supervisor tied to sites the hours of those sites only', () => {
    const access = withRole('supervisor', [NORTH]);
    expect(seesSiteHours(READER, access, NORTH)).toBe(true);
    expect(seesSiteHours(READER, access, SOUTH)).toBe(false);
  });

  it('reads a Core grant site by site: a viewer everywhere who supervises one site', () => {
    const access = granted(
      { role: 'crew.viewer', permissions: template('crew.viewer').permissions, sites: 'all' },
      { role: 'crew.supervisor', permissions: template('crew.supervisor').permissions, sites: [NORTH] },
    );
    expect(seesSiteHours(READER, access, NORTH)).toBe(true);
    expect(seesSiteHours(READER, access, SOUTH)).toBe(false);
  });

  it('gives no hours to a custom role that reads the workspace and holds neither time card right', () => {
    const reads = granted({
      role: 'custom:reads',
      permissions: ['crew.workspace.read', 'crew.schedule.read', 'crew.attendance.read'],
      sites: 'all',
    });
    expect(seesSiteHours(READER, reads, NORTH)).toBe(false);
    const approves = granted({
      role: 'custom:approves',
      permissions: ['crew.workspace.read', 'crew.hours.approve'],
      sites: 'all',
    });
    expect(seesSiteHours(READER, approves, NORTH)).toBe(true);
  });
});

describe('homeSiteTiles', () => {
  it('draws the head counts for everyone and the hours tile only with the hours', () => {
    expect(homeSiteTiles({ seesHours: true })).toEqual([...HOME_SITE_TILES]);
    expect(homeSiteTiles({ seesHours: false })).toEqual(['onSite', 'notHereYet']);
  });
});
