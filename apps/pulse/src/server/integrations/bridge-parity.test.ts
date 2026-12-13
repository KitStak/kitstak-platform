/**
 * Pulse and @kitstak/pulse-bridge must agree on who a person is in Pulse and on the five
 * status words, because sibling apps show Pulse numbers through the bridge. This walks every
 * combination of inputs through both resolvers and fails on the first difference. The allow-all
 * rule is not a copy: Pulse imports the shared package's, and this checks that it still does.
 * src/server/domain/wms-role.db.test.ts runs both resolvers against the database in each
 * environment.
 */
import { describe, expect, it } from 'vitest';
import { entitlementsAllowAll as sharedAllowAll } from '@kitstak/entitlements/dev';
import {
  PULSE_STATUS_LABELS as BRIDGE_LABELS,
  PULSE_ROLES as BRIDGE_ROLES,
  parseOrgRole as bridgeParseOrgRole,
  resolveAccess as bridgeResolve,
} from '@kitstak/pulse-bridge';
import { pulseAllows } from '@kitstak/pulse-bridge/authorize';
import { PULSE_STATUS_LABELS } from '@/lib/constants';
import {
  ORG_ROLES,
  PULSE_ACTION_MIN,
  PULSE_ROLES,
  canPulse,
  parseOrgRole,
  type OrgRole,
  type PulseAction,
} from '@/lib/permissions';
import { resolveAccess } from '@/server/domain/access';
import { entitlementsAllowAll } from '@/server/entitlements';

describe('bridge parity', () => {
  it('takes the allow-all rule from @kitstak/entitlements', () => {
    expect(entitlementsAllowAll).toBe(sharedAllowAll);
  });

  it('uses the same roles and the same five status words', () => {
    expect([...BRIDGE_ROLES]).toEqual([...PULSE_ROLES]);
    expect(BRIDGE_LABELS).toEqual(PULSE_STATUS_LABELS);
  });

  it('resolves the same role and the same money rights for every combination', () => {
    const explicitRoles: (string | null)[] = [null, ...PULSE_ROLES, 'not-a-role'];
    const orgRoles: (OrgRole | null)[] = [null, ...ORG_ROLES];
    let checked = 0;
    for (const explicitRole of explicitRoles) {
      for (const seesMoney of [false, true]) {
        {
          for (const orgRole of orgRoles) {
            for (const defaultMemberRole of PULSE_ROLES) {
              {
                const input = {
                  explicit: explicitRole === null ? null : { role: explicitRole, seesMoney },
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
    expect(checked).toBe(8 * 2 * 6 * 6);
  });

  it('reads org role lists the same way', () => {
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

  it('T-08: the central authorize() answers what canPulse answers, for every role and action', () => {
    const reader = { orgId: 'org-1', userId: 'user-1' };
    for (const role of PULSE_ROLES) {
      for (const action of Object.keys(PULSE_ACTION_MIN) as PulseAction[]) {
        expect({ role, action, allow: pulseAllows(reader, role, false, action) }).toEqual({
          role,
          action,
          allow: canPulse(role, action),
        });
      }
    }
  });
});
