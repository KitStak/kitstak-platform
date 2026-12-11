/**
 * Pulse and @kitstak/pulse-bridge must agree on who a person is in Pulse and on the five
 * status words, because sibling apps show Pulse numbers through the bridge. This walks every
 * combination of inputs through both resolvers and fails on the first difference. The warehouse
 * half of the rule and the allow-all rule are not copies: Pulse imports the bridge's and the
 * shared package's, and this checks that it still does. src/server/domain/wms-role.db.test.ts
 * runs both resolvers against the database in each environment.
 */
import { describe, expect, it } from 'vitest';
import { entitlementsAllowAll as sharedAllowAll } from '@kitstak/entitlements/dev';
import {
  PULSE_STATUS_LABELS as BRIDGE_LABELS,
  PULSE_ROLES as BRIDGE_ROLES,
  WMS_ORG_ROLES as BRIDGE_WMS_ORG_ROLES,
  parseOrgRole as bridgeParseOrgRole,
  pulseRoleFromWmsUser as bridgeWmsRole,
  resolveAccess as bridgeResolve,
  wmsRoleCounts as bridgeWmsRoleCounts,
} from '@kitstak/pulse-bridge';
import { PULSE_STATUS_LABELS } from '@/lib/constants';
import {
  ORG_ROLES,
  PULSE_ROLES,
  canPulse,
  parseOrgRole,
  type OrgRole,
  type PulseRole,
} from '@/lib/permissions';
import { WMS_ORG_ROLES, pulseRoleFromWmsUser, resolveAccess, wmsRoleCounts } from '@/server/domain/access';
import { entitlementsAllowAll } from '@/server/entitlements';

describe('bridge parity', () => {
  it('takes the warehouse rule from the bridge and the allow-all rule from @kitstak/entitlements', () => {
    expect(pulseRoleFromWmsUser).toBe(bridgeWmsRole);
    expect(wmsRoleCounts).toBe(bridgeWmsRoleCounts);
    expect(WMS_ORG_ROLES).toBe(BRIDGE_WMS_ORG_ROLES);
    expect([...WMS_ORG_ROLES].sort()).toEqual(['admin', 'member', 'owner']);
    expect(entitlementsAllowAll).toBe(sharedAllowAll);
  });

  it('uses the same roles and the same five status words', () => {
    expect([...BRIDGE_ROLES]).toEqual([...PULSE_ROLES]);
    expect(BRIDGE_LABELS).toEqual(PULSE_STATUS_LABELS);
  });

  it('resolves the same role and the same money rights for every combination', () => {
    const explicitRoles: (string | null)[] = [null, ...PULSE_ROLES, 'not-a-role'];
    const wmsRoles: (PulseRole | null)[] = [null, ...PULSE_ROLES];
    const orgRoles: (OrgRole | null)[] = [null, ...ORG_ROLES];
    const WMS_ACCESS = ['full', 'read_only', 'locked'] as const;
    let checked = 0;
    for (const explicitRole of explicitRoles) {
      for (const seesMoney of [false, true]) {
        for (const wmsRole of wmsRoles) {
          for (const orgRole of orgRoles) {
            for (const defaultMemberRole of PULSE_ROLES) {
              for (const wmsAccess of WMS_ACCESS) {
                const input = {
                  explicit: explicitRole === null ? null : { role: explicitRole, seesMoney },
                  wmsRole,
                  wmsAccess,
                  orgRole,
                  defaultMemberRole,
                };
                const ours = resolveAccess(input);
                const theirs = bridgeResolve(input);
                expect({
                  role: theirs.role,
                  source: theirs.source,
                  seesMoney: theirs.seesMoney,
                  seesWages: theirs.seesWages,
                }).toEqual({
                  role: ours.role,
                  source: ours.source,
                  seesMoney: ours.seesMoney,
                  seesWages: ours.seesWages,
                });
                expect(theirs.canLog).toBe(canPulse(ours.role, 'production:log'));
                expect(theirs.canManageJobs).toBe(canPulse(ours.role, 'job:manage'));
                checked += 1;
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(9000);
  });

  it('reads warehouse users and org role lists the same way', () => {
    for (const userType of [null, 'Owner', 'Operation', 'Client', 'owner']) {
      for (const role of [null, 'Admin', 'Manager', 'Operator', 'Viewer', 'other']) {
        for (const isApiUser of [false, true]) {
          expect(bridgeWmsRole({ userType, role, isApiUser })).toBe(
            pulseRoleFromWmsUser({ userType, role, isApiUser }),
          );
        }
      }
    }
    for (const raw of [
      null,
      '',
      'owner',
      'member,admin',
      'deactivated:member',
      'guest',
      'viewer,member',
      'nonsense',
    ]) {
      expect(bridgeParseOrgRole(raw)).toBe(parseOrgRole(raw));
    }
  });
});
