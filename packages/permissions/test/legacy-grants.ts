// Build the reference side exclusively from the committed pre-cutover fixtures.
// Registry names translate the old vocabulary, never the current role assignments.
import { readFileSync } from 'node:fs';
import { fromToday, idFor } from '../src/registry';

function snapshot<T>(name: string): T {
  return JSON.parse(readFileSync(new URL('./golden/' + name + '.json', import.meta.url), 'utf8'));
}
type Keys = Record<string, string[]>;

export function legacyGrants() {
  const grants = new Map<string, string[]>();
  function add(app: string, role: string, keys: string[], extra: string[] = []) {
    const permissions = keys.flatMap((key) => {
      const mapped = fromToday(app, key);
      if (!mapped.length) throw Error('Unmapped legacy grant ' + app + ' ' + key);
      return mapped;
    });
    grants.set(app + '.' + role, [...new Set([...permissions, ...extra])].sort());
  }
  const core = snapshot<{
    statements: Record<string, Keys>;
    access: Record<string, [boolean, unknown, Record<string, boolean>]>;
  }>('core');
  const crm = snapshot<Keys>('crm');
  const projects = snapshot<{ org: Keys; project: Keys }>('projects');
  for (const [role, statements] of Object.entries(core.statements)) {
    const [token, , billing] = core.access[role];
    const mapped = crm[role].flatMap((k) => fromToday('crm', k));
    const admin = role === 'owner' || role === 'admin';
    const permissions = Object.entries(statements).flatMap(([name, actions]) =>
      actions.flatMap((a) => fromToday('better_auth', name + ':' + a)),
    );
    permissions.push(...mapped.filter((p) => p.startsWith('core.')), 'core.api_tokens.create');
    for (const key of ['canView', 'canManage', 'canStartTrial', 'canAssignManagers'])
      if (billing[key]) permissions.push(idFor('fn', key));
    if (token) permissions.push(idFor('fn', 'isTokenManager'));
    if (admin) permissions.push(idFor('fn', 'requireManager'));
    add('core', role, [], permissions);
    if (role === 'warehouse' || role === 'billing') continue;
    add('projects', role, projects.org[role]);
    add(
      'crm',
      role,
      [],
      [
        ...mapped.filter((p) => p.startsWith('crm.')),
        ...(admin ? ['crm.boards.read_all', 'crm.api_tokens.read_all', 'crm.trash.purge'] : []),
      ],
    );
  }
  for (const [role, keys] of Object.entries(projects.project)) add('projects', 'project_' + role, keys);
  for (const [role, [keys]] of Object.entries(snapshot<Record<string, string[][]>>('wms')))
    if (role !== 'unknown') add('wms', role, keys);
  for (const [role, keys] of Object.entries(snapshot<{ roles: Keys }>('crew').roles))
    if (role !== 'none') add('crew', role, keys);
  add('crew', 'linked_person', ['self:clock', 'self:read', 'self:request']);
  for (const [role, [, keys]] of Object.entries(
    snapshot<{ roles: Record<string, string[][]> }>('ledger').roles,
  )) {
    if (role !== 'none')
      add('ledger', role, keys, keys.includes('money:read') ? [idFor('ledger', 'seesBalances')] : []);
  }
  add('ledger', 'approves_bills', ['bill:approve']);
  add('ledger', 'sees_balances', ['seesBalances']);
  for (const [role, [keys, wages, , money]] of Object.entries(
    snapshot<{ roles: Record<string, [string[], boolean, boolean, boolean]> }>('pulse').roles,
  )) {
    if (role === 'none') continue;
    // Supervisor imports and the higher roles' full import include floor streams (§3.6).
    if (role === 'supervisor' || keys.includes('import:run')) keys.push('canImportStream');
    if (wages) keys.push('canSeeWages');
    if (money) keys.push('canSeeMoney');
    add('pulse', role, keys);
  }
  add('pulse', 'sees_money', ['canSeeMoney']);
  return grants;
}
