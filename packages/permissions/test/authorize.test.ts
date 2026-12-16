// The decision table of T-20 section 5.2, the union properties (test 10) and the negative cases (test 5) that
// need no database.
import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  assignTemplate,
  authorize,
  effectivePermissions,
  fieldDenies,
  holds,
  type Principal,
  type RoleAssignment,
} from '../src';

const ORG = 'org-1';
const session = (...assignments: RoleAssignment[]): Principal => ({
  kind: 'session',
  userId: 'u1',
  orgId: ORG,
  assignments,
});
const full = { entitlements: { ledger: 'full', crew: 'full', wms: 'full', pulse: 'full' } } as const;
const here = { orgId: ORG };

describe('authorize', () => {
  const bookkeeper = session(assignTemplate('ledger.bookkeeper'));

  it('allows a permission the role grants', () => {
    expect(authorize(bookkeeper, 'ledger.invoices.write', here, full)).toMatchObject({ allow: true });
  });

  it('refuses an unknown permission, deny by default', () => {
    expect(authorize(bookkeeper, 'ledger.invoices.approve', here, full)).toMatchObject({
      status: 403,
      layer: 'unknown',
    });
  });

  it('refuses a permission no role grants with 403', () => {
    expect(authorize(bookkeeper, 'ledger.periods.reopen', here, full)).toMatchObject({
      allow: false,
      status: 403,
      layer: 'permission',
    });
    expect(authorize(session(), 'ledger.money.read', here, full)).toMatchObject({ status: 403 });
  });

  it('reads another org record as missing', () => {
    expect(authorize(bookkeeper, 'ledger.invoices.write', { orgId: 'org-2' }, full)).toMatchObject({
      status: 404,
      layer: 'tenant',
    });
  });

  it('refuses writes in view only, allows reads, and refuses everything when locked or unknown', () => {
    const viewOnly = { entitlements: { ledger: 'view_only' } } as const;
    expect(authorize(bookkeeper, 'ledger.invoices.write', here, viewOnly)).toMatchObject({
      status: 402,
      code: 'plan.read_only',
    });
    expect(authorize(bookkeeper, 'ledger.payables.read', here, viewOnly)).toMatchObject({ allow: true });
    expect(
      authorize(bookkeeper, 'ledger.payables.read', here, { entitlements: { ledger: 'locked' } }),
    ).toMatchObject({
      status: 402,
      code: 'plan.locked',
    });
    expect(authorize(bookkeeper, 'ledger.payables.read', here, { entitlements: {} })).toMatchObject({
      status: 402,
    });
  });

  it('never lets a role from another app raise access (PR-5)', () => {
    const wmsAdmin = session(assignTemplate('wms.admin'));
    // A forged assignment: a WMS role that lists a Pulse permission.
    const forged = session({
      app: 'wms',
      role: 'wms.admin',
      permissions: ['pulse.wages.read', 'pulse.money.read'],
    });
    for (const p of [wmsAdmin, forged]) {
      expect(authorize(p, 'pulse.wages.read', here, full)).toMatchObject({ status: 403 });
      expect(holds(p, 'pulse.money.read')).toBe(false);
    }
  });

  it('keeps a scope with the assignment that grants the permission (section 5.3)', () => {
    const p = session(
      assignTemplate('crew.supervisor', { site: ['a'] }),
      assignTemplate('crew.viewer', { site: 'all' }),
    );
    expect(authorize(p, 'crew.punches.edit', { orgId: ORG, scope: { site: 'a' } }, full)).toMatchObject({
      allow: true,
    });
    expect(authorize(p, 'crew.punches.edit', { orgId: ORG, scope: { site: 'b' } }, full)).toMatchObject({
      status: 404,
    });
    expect(authorize(p, 'crew.schedule.read', { orgId: ORG, scope: { site: 'b' } }, full)).toMatchObject({
      allow: true,
    });
  });

  it('reads an empty or missing scope as none, and all only when written (PR-6)', () => {
    const at = { orgId: ORG, scope: { site: 'a' } };
    expect(
      authorize(session(assignTemplate('crew.supervisor', { site: [] })), 'crew.punches.edit', at, full),
    ).toMatchObject({ status: 404 });
    expect(
      authorize(session(assignTemplate('crew.supervisor')), 'crew.punches.edit', at, full),
    ).toMatchObject({ status: 404 });
    expect(
      authorize(session(assignTemplate('crew.supervisor', { site: 'all' })), 'crew.punches.edit', at, full),
    ).toMatchObject({ allow: true });
    const noSite = { orgId: ORG, scope: { site: null } };
    expect(
      authorize(
        session(assignTemplate('crew.supervisor', { site: ['a'] })),
        'crew.punches.edit',
        noSite,
        full,
      ),
    ).toMatchObject({ status: 404 });
  });

  it('runs the state rule last and refuses with 409 and its reason', () => {
    const closed = { ...full, state: () => 'This month is closed.' };
    expect(authorize(bookkeeper, 'ledger.journal.post', here, closed)).toMatchObject({
      status: 409,
      reason: 'This month is closed.',
    });
    expect(authorize(session(), 'ledger.journal.post', here, closed)).toMatchObject({ status: 403 });
  });

  it('limits a token to its scopes and its owner, and never to role management', () => {
    const token = (allows: string[]): Principal => ({
      kind: 'token',
      userId: 'u1',
      orgId: ORG,
      assignments: [assignTemplate('ledger.bookkeeper')],
      tokenAllows: allows,
      tokenRequest: { app: 'ledger', action: 'invoices.create_draft', level: 'write' },
    });
    expect(authorize(token(['ledger.invoices.write']), 'ledger.invoices.write', here, full)).toMatchObject({
      allow: true,
    });
    expect(authorize(token([]), 'ledger.invoices.write', here, full)).toMatchObject({
      status: 403,
      code: 'token_scope',
    });
    expect(authorize(token(['ledger.periods.reopen']), 'ledger.periods.reopen', here, full)).toMatchObject({
      code: 'forbidden',
    });
    const owner: Principal = {
      kind: 'token',
      userId: 'u1',
      orgId: ORG,
      assignments: [assignTemplate('ledger.owner')],
      tokenAllows: ['ledger.roles.manage'],
    };
    expect(authorize(owner, 'ledger.roles.manage', here, full)).toMatchObject({ code: 'token_scope' });
  });

  it('lets a kiosk do only its fixed actions, at its own site', () => {
    const kiosk: Principal = {
      kind: 'kiosk',
      orgId: ORG,
      siteId: 's1',
      userId: 'u1',
      assignments: [
        assignTemplate('crew.linked_person', { site: 'all' }),
        assignTemplate('crew.admin', { site: 'all' }),
      ],
    };
    expect(authorize(kiosk, 'crew.self.clock', { orgId: ORG, scope: { site: 's1' } }, full)).toMatchObject({
      allow: true,
    });
    expect(authorize(kiosk, 'crew.self.clock', { orgId: ORG, scope: { site: 's2' } }, full)).toMatchObject({
      code: 'kiosk',
    });
    // A record with no site, or no record at all, is refused too.
    expect(authorize(kiosk, 'crew.self.clock', { orgId: ORG }, full)).toMatchObject({ code: 'kiosk' });
    expect(authorize(kiosk, 'crew.self.clock', undefined, full)).toMatchObject({ code: 'kiosk' });
    expect(authorize(kiosk, 'crew.punches.edit', here, full)).toMatchObject({ code: 'kiosk' });
  });

  it('accepts a request already gated for layer 1, and only as a written choice', () => {
    expect(authorize(bookkeeper, 'ledger.invoices.write', here, { entitlements: 'gated' })).toMatchObject({
      allow: true,
    });
  });

  it('hides a field when any role carries the deny (PR-7)', () => {
    const p = session(
      { ...assignTemplate('wms.manager', { warehouse: 'all' }), denies: ['wms.carrier_cost'] },
      assignTemplate('wms.admin', { warehouse: 'all' }),
    );
    expect(fieldDenies(p, 'wms')).toEqual(['wms.carrier_cost']);
    expect(authorize(p, 'wms.shipment_orders.view', here, full)).toMatchObject({
      allow: true,
      denies: ['wms.carrier_cost'],
    });
  });
});

describe('union of roles (test 10)', () => {
  const templates = [
    'crew.viewer',
    'crew.lead',
    'crew.supervisor',
    'crew.payroll',
    'crew.admin',
    'crew.owner',
  ];
  it('adding a role never removes a permission', () => {
    for (const a of templates)
      for (const b of templates) {
        const one = effectivePermissions(session(assignTemplate(a)), 'crew');
        const two = effectivePermissions(session(assignTemplate(a), assignTemplate(b)), 'crew');
        for (const p of one) expect(two.has(p)).toBe(true);
      }
  });

  it('allows exactly what the union holds, for every permission of the app', () => {
    const p = session(assignTemplate('ledger.approver', {}), assignTemplate('ledger.viewer', {}));
    const held = effectivePermissions(p, 'ledger');
    for (const def of PERMISSIONS.filter((d) => d.id.startsWith('ledger.')))
      expect(authorize(p, def.id, here, full).allow, def.id).toBe(held.has(def.id));
  });
});
