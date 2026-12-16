import { expect, it } from 'vitest';
import { PERMISSIONS as wms } from '../../db/src/wms-permission-catalog';
import { PERMISSIONS, idFor, getPermission, tokenPermissions } from '../src/registry';

it('describes every registry permission, including each current WMS page and action', () => {
  for (const def of PERMISSIONS) expect(def.description.trim(), def.id).not.toBe('');
  for (const p of wms)
    expect(getPermission(idFor('wms', p.key))?.description).toBe(p.pageLabel + ' / ' + p.label);
});

it('only exposes sensitive rights through a named action, excluding membership and role administration', () => {
  const actions = new Set<string>();
  for (const p of PERMISSIONS) {
    if (p.risk === 'H') expect(p.token).toBe(p.tokenActions.length ? 'actions' : 'never');
    if (
      /\.(roles|project_members)\.|^core\.(members\.(?!read$)|invitations\.|billing\.|api_tokens\.)/.test(
        p.id,
      )
    )
      expect(p.token, p.id).toBe('never');
    for (const name of p.tokenActions) actions.add(name);
  }
  expect(actions.size).toBe(190);
  expect(tokenPermissions({ app: 'projects', action: 'programs.update', level: 'write' })).toEqual([
    'projects.projects.update',
  ]);
});

it('refuses unregistered scopes, inherited names, missing actions and crossed apps', () => {
  for (const [app, action] of [
    ['constructor', 'get'],
    ['pulse', 'constructor'],
    ['crew', '__proto__'],
    ['crm', 'items.get'],
    ['projects', 'invoices.create_draft'],
    ['ledger', undefined],
  ] as const)
    expect(tokenPermissions({ app, action, level: 'write' })).toEqual([]);
});

it('preserves the CRM platform token scopes without role management', () => {
  expect(tokenPermissions({ app: 'crm', level: 'read' })).toEqual([
    'core.org.read',
    'crm.workspaces.read',
    'crm.boards.read',
    'crm.items.read',
    'crm.updates.read',
    'core.members.read',
  ]);
  expect(tokenPermissions({ app: 'crm', level: 'write' })).toEqual([
    'crm.boards.create',
    'crm.boards.write',
    'crm.items.write',
    'crm.updates.write',
  ]);
});
