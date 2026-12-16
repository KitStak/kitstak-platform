import { describe, expect, it } from 'vitest';
import { isPulseRole, parseOrgRole, pulseRoleFromWmsUser, resolveAccess } from './access';
import { formatCents, formatMarginBp, statusTone } from './format';
import { getOverheadSummary, lastDays, thisMonth } from './read';
import type { BridgeExecutor } from './executor';
import { PULSE_STATUSES, PULSE_STATUS_LABELS } from './types';
import { pulseUrls } from './urls';

describe('resolveAccess', () => {
  it('an explicit Pulse role wins over the workspace role', () => {
    const access = resolveAccess({
      explicit: { role: 'viewer', seesMoney: false },
      orgRole: 'owner',
      defaultMemberRole: 'manager',
    });
    expect(access).toMatchObject({
      role: 'viewer',
      source: 'explicit',
      seesMoney: false,
      canLog: false,
      canManageJobs: false,
    });
  });

  it('the per person switch shows money to a supervisor', () => {
    expect(
      resolveAccess({
        explicit: { role: 'supervisor', seesMoney: true },
        orgRole: 'member',
        defaultMemberRole: 'none',
      }).seesMoney,
    ).toBe(true);
    expect(
      resolveAccess({
        explicit: { role: 'supervisor', seesMoney: false },
        orgRole: 'member',
        defaultMemberRole: 'none',
      }).seesMoney,
    ).toBe(false);
  });

  it('the switch never gives money to a person with no role', () => {
    expect(
      resolveAccess({
        explicit: { role: 'none', seesMoney: true },
        orgRole: 'owner',
        defaultMemberRole: 'none',
      }).seesMoney,
    ).toBe(false);
  });

  it('falls to the workspace role when there is no explicit row', () => {
    expect(resolveAccess({ explicit: null, orgRole: 'owner', defaultMemberRole: 'none' })).toMatchObject({
      role: 'owner',
      source: 'org',
      seesWages: true,
    });
    expect(resolveAccess({ explicit: null, orgRole: 'member', defaultMemberRole: 'viewer' }).role).toBe(
      'viewer',
    );
    expect(resolveAccess({ explicit: null, orgRole: 'guest', defaultMemberRole: 'manager' }).role).toBe(
      'none',
    );
  });

  it('T-08: a warehouse user row is no longer an input, so it never gives or raises a Pulse role', () => {
    // A member whose warehouse row says Owner used to become a Pulse admin (drift #237). Now the
    // only inputs are the explicit Pulse row and the workspace role.
    const input = { explicit: null, orgRole: 'member' as const, defaultMemberRole: 'none' as const };
    expect(resolveAccess({ ...input, wmsRole: 'admin', wmsAccess: 'full' } as never)).toMatchObject({
      role: 'none',
      source: 'org',
      seesWages: false,
    });
    expect(
      resolveAccess({
        explicit: { role: 'manager', seesMoney: false },
        orgRole: 'viewer',
        defaultMemberRole: 'none',
      }),
    ).toMatchObject({ role: 'manager', source: 'explicit' });
  });

  it('an unknown explicit role is ignored', () => {
    expect(
      resolveAccess({
        explicit: { role: 'boss', seesMoney: true },
        orgRole: 'admin',
        defaultMemberRole: 'none',
      }),
    ).toMatchObject({ role: 'admin', source: 'org' });
  });
});

describe('role helpers', () => {
  it('reads the best role from a Better Auth list and skips deactivated members', () => {
    expect(parseOrgRole('member,admin')).toBe('admin');
    expect(parseOrgRole('deactivated:member')).toBeNull();
    expect(parseOrgRole(null)).toBeNull();
  });

  it('still suggests a role from a warehouse user, for the People screen only', () => {
    expect(pulseRoleFromWmsUser({ userType: 'Owner', role: 'Viewer', isApiUser: false })).toBe('admin');
    expect(pulseRoleFromWmsUser({ userType: 'Operation', role: 'Operator', isApiUser: false })).toBe(
      'supervisor',
    );
    expect(pulseRoleFromWmsUser({ userType: 'Client', role: 'Admin', isApiUser: false })).toBe('none');
    expect(pulseRoleFromWmsUser({ userType: 'Operation', role: 'Admin', isApiUser: true })).toBe('none');
    expect(pulseRoleFromWmsUser({ userType: null, role: null, isApiUser: false })).toBeNull();
  });
});

describe('pulseUrls', () => {
  const urls = pulseUrls('http://localhost:3500/');

  it('builds job and log links', () => {
    expect(urls.job('J-1042')).toBe('http://localhost:3500/jobs/J-1042');
    expect(urls.log('abc')).toBe('http://localhost:3500/log?job=abc');
    expect(urls.log()).toBe('http://localhost:3500/log');
  });

  it('prefills a new job from a deal and leaves empty fields out', () => {
    expect(
      urls.newJobFromDeal({
        dealId: 'd1',
        name: 'Spring kits & co',
        value: 240000,
        accountItemId: 'a1',
        coreCustomerId: null,
      }),
    ).toBe(
      'http://localhost:3500/jobs/new?crmDeal=d1&name=Spring+kits+%26+co&value=240000&crmAccountItemId=a1',
    );
  });

  it('prefills a new ongoing job from a program (docs/programs/SPEC.md 6.1)', () => {
    expect(
      urls.newJobFromProgram({ programId: 'p1', name: 'Glove kits', clientHint: 'c1', unitLabel: 'kits' }),
    ).toBe('http://localhost:3500/jobs/new?program=p1&name=Glove+kits&clientHint=c1&unitLabel=kits');
    expect(urls.newJobFromProgram({ programId: 'p1' })).toBe('http://localhost:3500/jobs/new?program=p1');
  });

  it('links a client by whichever id is known', () => {
    expect(urls.client({ pulseClientId: 'p1' })).toBe('http://localhost:3500/clients/p1');
    expect(urls.client({ coreCustomerId: 'c1' })).toBe(
      'http://localhost:3500/clients/by-link?coreCustomerId=c1',
    );
    expect(urls.byLink('wms_work_order', 'w1')).toBe(
      'http://localhost:3500/jobs/by-link?type=wms_work_order&id=w1',
    );
  });
});

describe('format', () => {
  it('prints money and margins the same on every machine', () => {
    expect(formatCents(1234567)).toBe('$12,346');
    expect(formatCents(1234567, { cents: true })).toBe('$12,345.67');
    expect(formatCents(-5000)).toBe('-$50');
    expect(formatCents(null)).toBe('Hidden');
    expect(formatMarginBp(3150)).toBe('31.5%');
    expect(formatMarginBp(-1266)).toBe('-12.7%');
    expect(formatMarginBp(null)).toBe('No margin yet');
  });

  it('has a label and a tone for every status', () => {
    for (const status of PULSE_STATUSES) {
      expect(PULSE_STATUS_LABELS[status].length).toBeGreaterThan(0);
      expect(statusTone(status) === 'quiet').toBe(status === 'no_data');
    }
    expect(statusTone(null)).toBe('quiet');
  });
});

describe('date ranges', () => {
  const now = new Date('2026-11-18T15:00:00Z');
  it('last 30 days includes today', () => {
    expect(lastDays(30, now)).toEqual({ from: '2026-10-20', to: '2026-11-18' });
  });
  it('this month starts on the first', () => {
    expect(thisMonth(now)).toEqual({ from: '2026-11-01', to: '2026-11-18' });
  });
});

describe('getOverheadSummary', () => {
  const who = {
    orgId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    userId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  };

  it('fails soft when the database errors', async () => {
    const broken = { execute: () => Promise.reject(new Error('down')) } as unknown as BridgeExecutor;
    expect(await getOverheadSummary(broken, who, { from: '2026-01-01', to: '2026-01-31' })).toEqual({
      available: false,
      reason: 'not_installed',
    });
  });

  it('refuses ids that are not ids', async () => {
    const unused = { execute: () => Promise.reject(new Error('not called')) } as unknown as BridgeExecutor;
    expect(
      await getOverheadSummary(
        unused,
        { orgId: 'x', userId: who.userId },
        { from: '2026-01-01', to: '2026-01-31' },
      ),
    ).toEqual({ available: false, reason: 'no_access' });
  });
});

it('rejects inherited property names and treats any suspended role as a suspended membership', () => {
  for (const key of ['constructor', 'toString', '__proto__']) {
    expect(parseOrgRole(key)).toBeNull();
    expect(parseOrgRole(key + ',member')).toBe('member');
    expect(isPulseRole(key)).toBe(false);
  }
  expect(parseOrgRole('owner, DeAcTiVaTeD:member')).toBeNull();
  expect(parseOrgRole('DEACTIVATED:member,admin')).toBeNull();
});
