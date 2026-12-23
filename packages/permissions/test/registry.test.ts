// Test 8 of T-20 section 6: the registry is complete and consistent against the names the code checks today.
import { describe, expect, it } from 'vitest';
import * as crm from '../../../apps/crm/src/server/rbac/permissions';
import * as crew from '../../../apps/crew/src/lib/permissions';
import * as pulse from '../../../apps/pulse/src/lib/permissions';
import { LEDGER_RIGHTS } from '../../ledger-bridge/src/types';
import { PERMISSION_KEYS } from '../../db/src/wms-permission-catalog';
import { orgRoles } from '../../auth/src/access-control';
import projectActions from './project-actions.json';
import { APPS, PERMISSIONS, PERMISSION_ID, appOf, fromToday, isSensitive } from '../src';

// Three segment capability ids whose middle is not an app id: the only ones that could clash (section 3.1, CR-3).
const CAPABILITY_IDS = [
  'wms.billing.to_ledger',
  'crm.quotes.priced',
  'projects.inventory.allocate',
  'projects.labor.track',
  'projects.billing.generate',
  'crew.jobs.from_pulse',
  'crew.sites.from_wms',
  'wms.people.from_crew',
];

describe('permission registry', () => {
  it('has the 544 permissions of section 3.10, 142 of them sensitive and 79 unchecked', () => {
    expect(PERMISSIONS).toHaveLength(544);
    expect(PERMISSIONS.filter((p) => isSensitive(p.id))).toHaveLength(142);
    expect(PERMISSIONS.filter((p) => p.unchecked)).toHaveLength(79);
  });

  it('names every permission app.resource.action, once, with a known app, risk and capability', () => {
    const ids = PERMISSIONS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PERMISSIONS) {
      expect(p.id).toMatch(PERMISSION_ID);
      expect(APPS).toContain(appOf(p.id));
      expect(['H', 'M', 'L']).toContain(p.risk);
      expect(p.capability).toMatch(/^[a-z]+\.[a-z_.]+$/);
    }
  });

  it('never names a permission like a cross-app capability (CR-3)', () => {
    for (const id of CAPABILITY_IDS) expect(PERMISSIONS.map((p) => p.id)).not.toContain(id);
  });

  const models: Array<[string, readonly string[]]> = [
    ['ledger', LEDGER_RIGHTS],
    ['crew', [...Object.keys(crew.CREW_ACTION_MIN), 'self:clock', 'self:read', 'self:request']],
    ['pulse', Object.keys(pulse.PULSE_ACTION_MIN)],
    ['crm', crm.PERMISSIONS],
    ['projects', [...projectActions.OrgAction, ...projectActions.ProjectAction]],
    ['wms', PERMISSION_KEYS],
    [
      'better_auth',
      Object.entries(orgRoles.owner.statements).flatMap(([resource, actions]) =>
        (actions as readonly string[]).map((action) => resource + ':' + action),
      ),
    ],
  ];

  it.each(models)('maps every %s name checked today, and names nothing the code lacks', (model, keys) => {
    for (const key of keys) expect(fromToday(model, key), model + ' ' + key).not.toHaveLength(0);
    const named = PERMISSIONS.flatMap((p) => p.today)
      .filter((t) => t.startsWith(model + ' '))
      .map((t) => t.slice(model.length + 1))
      // Function names (canSeeMoney) name a check with no key; they are not keys of the model.
      .filter((key) => key.includes(':') || key.includes('.'));
    for (const key of named) expect(keys, model + ' ' + key).toContain(key);
  });
});
