// Escalation (test 6 of T-20 section 6) for the rules that need no database.
import { describe, expect, it } from 'vitest';
import { assignTemplate, getTemplate, grantRefusal, type Grantor, type Principal } from '../src';

const as = (template: string, extra: Partial<Grantor> = {}): Grantor => ({
  principal: {
    kind: 'session',
    userId: 'u1',
    orgId: 'o',
    assignments: [assignTemplate(template)],
  } as Principal,
  orgOwnerOrAdmin: true,
  appOwner: template.endsWith('.owner'),
  freshSession: true,
  ...extra,
});
const role = (id: string) => ({ app: 'ledger' as const, permissions: getTemplate(id)!.permissions });

describe('grantRefusal', () => {
  it('lets an owner with a fresh session grant any Ledger role', () => {
    expect(grantRefusal(as('ledger.owner'), { ...role('ledger.owner'), makesOwner: true })).toBeNull();
  });

  it('lets only an owner make an owner', () => {
    expect(grantRefusal(as('ledger.admin'), { ...role('ledger.owner'), makesOwner: true })).toMatchObject({
      code: 'owner_only',
    });
  });

  it('refuses permissions the grantor does not hold (F-110)', () => {
    expect(grantRefusal(as('ledger.admin'), role('ledger.owner'))).toMatchObject({
      code: 'not_held',
      permissions: ['ledger.data.purge', 'ledger.periods.reopen'],
    });
  });

  it('asks an owner or admin with a fresh session for sensitive permissions (PR-8)', () => {
    expect(
      grantRefusal(as('ledger.owner', { freshSession: false }), role('ledger.bookkeeper')),
    ).toMatchObject({ code: 'sensitive_needs_fresh_session' });
    expect(
      grantRefusal(as('ledger.owner', { orgOwnerOrAdmin: false }), role('ledger.bookkeeper')),
    ).toMatchObject({ code: 'sensitive_needs_owner_or_admin' });
    expect(grantRefusal(as('ledger.owner', { orgOwnerOrAdmin: false }), role('ledger.submitter'))).toBeNull();
  });

  it('keeps sensitive permissions out of the default member role', () => {
    expect(grantRefusal(as('ledger.owner'), { ...role('ledger.viewer'), isDefault: true })).toMatchObject({
      code: 'sensitive_default',
    });
    expect(grantRefusal(as('ledger.owner'), { ...role('ledger.submitter'), isDefault: true })).toBeNull();
  });

  it('never lets a token grant', () => {
    const token = {
      ...as('ledger.owner'),
      principal: { ...as('ledger.owner').principal, kind: 'token', tokenAllows: [] } as Principal,
    };
    expect(grantRefusal(token, role('ledger.viewer'))).toMatchObject({ code: 'token' });
  });

  it('requires every deny for this app on the granted role, including scope-limited and deny-only rows', () => {
    const actor = as('wms.admin');
    const restricted: Grantor = {
      ...actor,
      principal: {
        kind: 'session',
        userId: 'u',
        orgId: 'o',
        assignments: [
          ...actor.principal.assignments,
          {
            app: 'wms',
            role: 'cost',
            permissions: [],
            denies: ['wms.carrier_cost'],
            scopes: { warehouse: ['east'] },
          },
          { app: 'wms', role: 'rate', permissions: [], denies: ['wms.rate_shopping_data'] },
          { app: 'ledger', role: 'other', permissions: [], denies: ['ledger.cost'] },
        ],
      },
    };
    const grant = { app: 'wms', permissions: assignTemplate('wms.viewer').permissions } as const;
    expect(grantRefusal(restricted, grant)).toEqual({
      code: 'restriction_held',
      denies: ['wms.carrier_cost', 'wms.rate_shopping_data'],
    });
    expect(grantRefusal(restricted, { ...grant, denies: ['wms.rate_shopping_data'] })).toEqual({
      code: 'restriction_held',
      denies: ['wms.carrier_cost'],
    });
    expect(
      grantRefusal(restricted, { ...grant, denies: ['wms.carrier_cost', 'wms.rate_shopping_data'] }),
    ).toBeNull();
    expect(grantRefusal(restricted, { app: 'wms', permissions: [] })).toBeNull();
  });

  it('never lets a grantor lift a restriction they carry', () => {
    const restricted: Grantor = {
      ...as('wms.admin'),
      principal: {
        kind: 'session',
        userId: 'u',
        orgId: 'o',
        assignments: [{ ...assignTemplate('wms.admin'), denies: ['wms.carrier_cost'] }],
      },
    };
    expect(
      grantRefusal(restricted, { app: 'wms', permissions: [], liftsDenies: ['wms.carrier_cost'] }),
    ).toMatchObject({ code: 'restriction_held' });
  });

  it('counts a restriction held on a Portal assignment for a Core grant, and the reverse', () => {
    const grantor = (app: 'portal' | 'core'): Grantor => ({
      ...as('ledger.owner'),
      principal: {
        kind: 'session',
        userId: 'u',
        orgId: 'o',
        assignments: [{ app, role: 'custom', permissions: [], denies: ['core.billing'] }],
      },
    });
    for (const [held, asked] of [
      ['portal', 'core'],
      ['core', 'portal'],
    ] as const)
      expect(
        grantRefusal(grantor(held), { app: asked, permissions: [], liftsDenies: ['core.billing'] }),
      ).toMatchObject({ code: 'restriction_held' });
  });
});
