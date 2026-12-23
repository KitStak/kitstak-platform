// The common rule for sensitive permissions (AZ-22): freshness, separation of duties and the composed grant check.
import { describe, expect, it } from 'vitest';
import {
  FRESH_SESSION_MS,
  PERMISSIONS,
  SOD_PAIRS,
  assignTemplate,
  defaultRoleRefusal,
  getTemplate,
  grantorStanding,
  isFresh,
  isPermission,
  isSensitive,
  refusalMessage,
  sensitiveGrantRefusal,
  sensitiveOf,
  sodConflicts,
  type GrantRefusal,
  type Principal,
  type SensitiveGrantor,
} from '../src';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms);

const as = (template: string, extra: Partial<SensitiveGrantor> = {}): SensitiveGrantor => ({
  principal: {
    kind: 'session',
    userId: 'u1',
    orgId: 'o',
    assignments: [assignTemplate(template)],
  } as Principal,
  orgOwnerOrAdmin: true,
  appOwner: template.endsWith('.owner'),
  signedInAt: ago(60_000),
  ...extra,
});
const role = (id: string) => ({ app: getTemplate(id)!.app, permissions: getTemplate(id)!.permissions });

describe('isFresh', () => {
  it('has one window of 15 minutes, closed at both ends', () => {
    expect(FRESH_SESSION_MS).toBe(15 * 60_000);
    expect(isFresh(ago(0), NOW)).toBe(true);
    expect(isFresh(ago(FRESH_SESSION_MS), NOW)).toBe(true);
    expect(isFresh(ago(FRESH_SESSION_MS + 1), NOW)).toBe(false);
  });

  it('reads a date, an ISO string, epoch milliseconds and a session row', () => {
    expect(isFresh(ago(1000).toISOString(), new Date(NOW))).toBe(true);
    expect(isFresh(NOW - 1000, NOW)).toBe(true);
    expect(isFresh({ createdAt: ago(1000) }, NOW)).toBe(true);
    expect(isFresh({ createdAt: ago(FRESH_SESSION_MS + 1).toISOString() }, NOW)).toBe(false);
  });

  it('is never fresh without a readable sign in time, or with one in the future', () => {
    for (const missing of [null, undefined, '', 'not a date', Number.NaN, {}, { createdAt: null }])
      expect(isFresh(missing, NOW)).toBe(false);
    expect(isFresh(new Date(NOW + 1), NOW)).toBe(false);
  });
});

describe('sodConflicts', () => {
  it('names only registry permissions, both sensitive, in two different halves', () => {
    expect(SOD_PAIRS.length).toBeGreaterThan(0);
    expect(new Set(SOD_PAIRS.map((pair) => pair.id)).size).toBe(SOD_PAIRS.length);
    for (const pair of SOD_PAIRS) {
      expect(pair.permissions[0]).not.toBe(pair.permissions[1]);
      for (const id of pair.permissions) {
        expect(isPermission(id), id).toBe(true);
        expect(isSensitive(id), id).toBe(true);
      }
      expect(pair.warning).not.toMatch(/[\u2013\u2014]|--/);
    }
  });

  it('flags a role that approves and pays bills, and nothing less', () => {
    expect(sodConflicts(['ledger.bills.approve', 'ledger.bills.pay']).map((p) => p.id)).toEqual([
      'ledger.bills.approve_and_pay',
    ]);
    expect(sodConflicts(new Set(getTemplate('ledger.owner')!.permissions))).toHaveLength(1);
    expect(sodConflicts(['ledger.bills.approve'])).toEqual([]);
    expect(sodConflicts(getTemplate('ledger.bookkeeper')!.permissions)).toEqual([]);
    expect(sodConflicts([])).toEqual([]);
  });
});

describe('sensitiveGrantRefusal', () => {
  it('lets an owner or admin with a recent sign in grant a sensitive role', () => {
    expect(sensitiveGrantRefusal(as('ledger.owner'), role('ledger.bookkeeper'), NOW)).toBeNull();
  });

  it('decides freshness from the sign in time, with no flag a caller can set', () => {
    const stale = as('ledger.owner', { signedInAt: ago(FRESH_SESSION_MS + 1) });
    expect(sensitiveGrantRefusal(stale, role('ledger.bookkeeper'), NOW)).toMatchObject({
      code: 'sensitive_needs_fresh_session',
    });
    expect(
      sensitiveGrantRefusal(as('ledger.owner', { signedInAt: null }), role('ledger.bookkeeper'), NOW),
    ).toMatchObject({ code: 'sensitive_needs_fresh_session' });
    const smuggled = { ...stale, freshSession: true } as SensitiveGrantor;
    expect(sensitiveGrantRefusal(smuggled, role('ledger.bookkeeper'), NOW)).toMatchObject({
      code: 'sensitive_needs_fresh_session',
    });
    // A role with nothing sensitive needs neither a recent sign in nor an owner or admin.
    expect(
      sensitiveGrantRefusal({ ...stale, orgOwnerOrAdmin: false }, role('ledger.submitter'), NOW),
    ).toBeNull();
  });

  it('keeps every rule of grantRefusal', () => {
    const cases: [SensitiveGrantor, Parameters<typeof sensitiveGrantRefusal>[1], GrantRefusal['code']][] = [
      [as('ledger.admin'), role('ledger.owner'), 'not_held'],
      [as('ledger.admin'), { ...role('ledger.admin'), makesOwner: true }, 'owner_only'],
      [
        as('ledger.owner', { orgOwnerOrAdmin: false }),
        role('ledger.viewer'),
        'sensitive_needs_owner_or_admin',
      ],
      [as('ledger.owner'), { ...role('ledger.viewer'), isDefault: true }, 'sensitive_default'],
    ];
    for (const [grantor, request, code] of cases)
      expect(sensitiveGrantRefusal(grantor, request, NOW)?.code, code).toBe(code);
    const token = {
      ...as('ledger.owner'),
      principal: { ...as('ledger.owner').principal, kind: 'token', tokenAllows: [] } as Principal,
    };
    expect(sensitiveGrantRefusal(token, role('ledger.submitter'), NOW)).toMatchObject({ code: 'token' });
  });
});

describe('defaultRoleRefusal', () => {
  it('refuses every default role that holds a sensitive permission, whoever asks', () => {
    for (const id of ['pulse.manager', 'crew.supervisor', 'ledger.viewer'])
      expect(defaultRoleRefusal(as(id.split('.')[0] + '.owner'), role(id), NOW), id).toMatchObject({
        code: 'sensitive_default',
        permissions: sensitiveOf(getTemplate(id)!.permissions),
      });
  });

  it('allows the defaults that hold nothing sensitive, and no default at all', () => {
    for (const id of ['pulse.supervisor', 'pulse.viewer', 'crew.lead', 'crew.viewer', 'ledger.submitter'])
      expect(defaultRoleRefusal(as(id.split('.')[0] + '.owner'), role(id), NOW), id).toBeNull();
    expect(defaultRoleRefusal(as('pulse.owner'), { app: 'pulse', permissions: [] }, NOW)).toBeNull();
  });

  it('still asks that the grantor holds the role', () => {
    expect(defaultRoleRefusal(as('pulse.viewer'), role('pulse.supervisor'), NOW)).toMatchObject({
      code: 'not_held',
    });
  });
});

describe('refusalMessage', () => {
  it('has a plain sentence for every refusal', () => {
    const codes: GrantRefusal['code'][] = [
      'token',
      'owner_only',
      'not_held',
      'restriction_held',
      'sensitive_default',
      'sensitive_needs_owner_or_admin',
      'sensitive_needs_fresh_session',
    ];
    for (const code of codes) {
      const text = refusalMessage({ code, permissions: [], denies: [] } as unknown as GrantRefusal);
      expect(text.length, code).toBeGreaterThan(10);
      expect(text).not.toMatch(/[\u2013\u2014]|--/);
    }
  });

  it('counts the sensitive permissions of the registry through one predicate', () => {
    expect(sensitiveOf(PERMISSIONS.map((p) => p.id))).toHaveLength(142);
  });

  it('reads a grantor standing from the registry owner template and the organization role', () => {
    const owner = [assignTemplate('pulse.owner')];
    const admin = [assignTemplate('pulse.admin')];
    expect(grantorStanding('pulse', owner, 'member')).toEqual({ appOwner: true, orgOwnerOrAdmin: false });
    expect(grantorStanding('pulse', admin, 'admin')).toEqual({ appOwner: false, orgOwnerOrAdmin: true });
    expect(grantorStanding('crew', owner, 'owner')).toEqual({ appOwner: false, orgOwnerOrAdmin: true });
    expect(grantorStanding('pulse', [{ ...owner[0]!, permissions: [] }], null)).toEqual({
      appOwner: false,
      orgOwnerOrAdmin: false,
    });
  });
});
