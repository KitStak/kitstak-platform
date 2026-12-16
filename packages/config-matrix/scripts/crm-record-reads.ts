import type { Read } from './ci-paired';

type Fixture = 'boardId' | 'itemId' | 'workspaceId' | 'missingRecordId';
const get = (path: string, permission: string, fixture?: Fixture) => ({
  app: 'crm' as const,
  path: '/api/v1/' + path,
  permission,
  fixture,
});
const missingItem = (path: string) => get(path, 'item:read', 'missingRecordId');

export const crmRecordReads = {
  'crm.admin-usage': get('admin/usage', 'org:update'),
  'crm.shell-home': get('shell/home?today=2026-01-05&weekEnd=2026-01-11&overdueFrom=2025-12-01', 'org:read'),
  'crm.duplicates': get('crm/duplicates?kind=contacts', 'item:read'),

  'crm.workspace': get('workspaces/:id', 'workspace:read', 'workspaceId'),
  'crm.workspace-tree': get('workspaces/:id/tree', 'workspace:read', 'workspaceId'),
  'crm.workspace-members': get('shell/workspaces/:id/members', 'workspace:read', 'workspaceId'),

  'crm.board-activity': get('boards/:id/activity?limit=5', 'board:read', 'boardId'),
  'crm.board-automations': get('boards/:id/automations', 'automation:read', 'boardId'),
  'crm.board-files': get('boards/:id/files', 'file:read', 'boardId'),
  'crm.board-full': get('boards/:id/full?limit=5', 'board:read', 'boardId'),
  'crm.board-views': get('boards/:id/views', 'board:read', 'boardId'),
  'crm.board-runs': get('automation-center/boards/:id/runs?limit=5', 'automation:read', 'boardId'),

  'crm.item': get('items/:id', 'item:read', 'itemId'),
  'crm.item-activity': get('items/:id/activity?limit=5', 'item:read', 'itemId'),
  'crm.item-files': get('items/:id/files', 'file:read', 'itemId'),
  'crm.item-links': get('items/:id/links', 'item:read', 'itemId'),
  'crm.item-subitems': get('items/:id/subitems', 'item:read', 'itemId'),
  'crm.item-updates': get('items/:id/updates', 'update:read', 'itemId'),
  'crm.item-subscribers': get('item-panel/items/:id/subscribers', 'item:read', 'itemId'),

  // Absent UUIDs distinguish org permission denials from record lookup failures.
  // Bridge handlers below require the local item before resolving any sibling data.
  'crm.automation': get('automations/:id', 'automation:read', 'missingRecordId'),
  'crm.automation-runs': get('automations/:id/runs?limit=5', 'automation:read', 'missingRecordId'),
  'crm.dashboard': get('dashboards/:id', 'dashboard:read', 'missingRecordId'),
  'crm.widget-data': get('widgets/:id/data', 'dashboard:read', 'missingRecordId'),
  'crm.update-readers': get('item-panel/updates/:id/readers', 'update:read', 'missingRecordId'),
  'crm.account': missingItem('crm/accounts/:id'),
  'crm.contact': missingItem('crm/contacts/:id'),
  'crm.activity-options': missingItem('crm/activity-options/:id'),
  'crm.lead-conversion': missingItem('crm/leads/:id/conversion'),
  'crm.account-wms-link': missingItem('crm/accounts/:id/wms-link'),
  'crm.item-ledger': missingItem('crm/items/:id/ledger'),
  'crm.item-programs': missingItem('crm/items/:id/programs'),
  'crm.item-pulse': missingItem('crm/items/:id/pulse'),
  'crm.item-wms-activity': missingItem('crm/items/:id/wms-activity'),
  'crm.item-wms-client': missingItem('crm/items/:id/wms-client'),
} as const;

type Route = keyof typeof crmRecordReads;

function expected(route: Route, role: string): 200 | 403 | 404 {
  const { fixture, permission } = crmRecordReads[route];
  if (permission === 'org:update') return role === 'owner' || role === 'admin' ? 200 : 403;
  if (role === 'guest' && ['automation:read', 'dashboard:read', 'workspace:read'].includes(permission))
    return 403;
  if (fixture === 'missingRecordId' || (role === 'guest' && fixture)) return 404;
  return 200;
}

const knownRole = (role: string) => /^(owner|admin|member[1-4]|viewer|guest)$/.test(role);

export function crmRecordChecks(role: string): Read[] {
  if (!knownRole(role)) throw Error('Unknown CRM fixture role');
  return (Object.keys(crmRecordReads) as Route[]).map((route): Read => {
    const { fixture } = crmRecordReads[route];
    return fixture ? [route, expected(route, role), fixture] : [route, expected(route, role)];
  });
}

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown) => typeof v === 'string' && v.length > 0;
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const rows = (v: unknown, valid: (r: Row) => boolean) =>
  Array.isArray(v) && v.every((r) => row(r) && valid(r));
const named = (r: Row) => text(r.id) && text(r.name);
const workspace = (v: unknown, id?: string) => row(v) && named(v) && v.id === id && v.kind === 'open';
const item = (r: Row) => named(r) && text(r.boardId) && text(r.groupId) && row(r.values);
const linked = (r: Row) =>
  named(r) &&
  text(r.boardId) &&
  text(r.columnKey) &&
  (r.direction === 'incoming' || r.direction === 'outgoing');

export function validCrmRecordRead(route: string, data: unknown, role: string, id?: string): boolean {
  if (!knownRole(role) || !Object.hasOwn(crmRecordReads, route)) return false;
  const key = route as Route;
  if (expected(key, role) !== 200 || (crmRecordReads[key].fixture && !id)) return false;
  switch (route) {
    case 'crm.admin-usage':
      return (
        row(data) &&
        row(data.seats) &&
        count(data.seats.active) &&
        count(data.workspaces) &&
        count(data.boards) &&
        count(data.items) &&
        count(data.dashboards) &&
        row(data.automations) &&
        count(data.automations.total)
      );
    case 'crm.shell-home':
      return (
        row(data) &&
        rows(data.recents, named) &&
        rows(data.work, (r) => named(r) && text(r.boardId)) &&
        rows(data.updates, (r) => text(r.id) && text(r.itemId) && text(r.boardId))
      );
    case 'crm.duplicates':
      return (
        row(data) &&
        data.kind === 'contacts' &&
        count(data.scanned) &&
        count(data.dismissedCount) &&
        typeof data.canEdit === 'boolean' &&
        Array.isArray(data.clusters) &&
        (data.board === null || (row(data.board) && named(data.board)))
      );
    case 'crm.workspace':
      return workspace(data, id);
    case 'crm.workspace-tree':
      return (
        row(data) &&
        workspace(data.workspace, id) &&
        rows(data.boards, (r) => named(r) && r.workspaceId === id) &&
        rows(data.folders, (r) => named(r) && r.workspaceId === id) &&
        rows(data.dashboards, (r) => named(r) && r.workspaceId === id)
      );
    case 'crm.workspace-members':
      return rows(
        data,
        (r) => text(r.userId) && text(r.email) && (r.role === 'owner' || r.role === 'member'),
      );
    case 'crm.board-activity':
    case 'crm.item-activity':
      return rows(
        data,
        (r) =>
          text(r.id) && text(r.action) && r[route === 'crm.board-activity' ? 'boardId' : 'itemId'] === id,
      );
    case 'crm.board-files':
    case 'crm.item-files':
      return rows(
        data,
        (r) =>
          named(r) &&
          text(r.mime) &&
          count(r.size) &&
          r[route === 'crm.board-files' ? 'boardId' : 'itemId'] === id,
      );
    case 'crm.board-automations':
      return rows(
        data,
        (r) =>
          named(r) &&
          r.boardId === id &&
          typeof r.enabled === 'boolean' &&
          row(r.trigger) &&
          Array.isArray(r.actions),
      );
    case 'crm.board-runs':
      return rows(
        data,
        (r) => text(r.id) && text(r.automationId) && text(r.automationName) && text(r.status),
      );
    case 'crm.board-views':
      return rows(
        data,
        (r) => named(r) && r.boardId === id && text(r.type) && typeof r.isDefault === 'boolean',
      );
    case 'crm.board-full':
      return (
        row(data) &&
        row(data.board) &&
        named(data.board) &&
        data.board.id === id &&
        count(data.totalItems) &&
        Array.isArray(data.items) &&
        data.items.length > 0 &&
        data.items.length <= 5 &&
        rows(data.items, (r) => item(r) && r.boardId === id) &&
        Array.isArray(data.columns) &&
        Array.isArray(data.groups) &&
        Array.isArray(data.views) &&
        Array.isArray(data.users)
      );
    case 'crm.item':
      return (
        row(data) &&
        row(data.item) &&
        item(data.item) &&
        data.item.id === id &&
        row(data.board) &&
        named(data.board) &&
        data.board.id === data.item.boardId &&
        Array.isArray(data.columns) &&
        rows(data.subitems, (r) => item(r) && r.parentItemId === id) &&
        rows(data.linkedItems, linked)
      );
    case 'crm.item-links':
      return rows(data, linked);
    case 'crm.item-subitems':
      return rows(data, (r) => item(r) && r.parentItemId === id);
    case 'crm.item-updates':
      return rows(
        data,
        (r) => text(r.id) && r.itemId === id && text(r.boardId) && row(r.body) && r.body.type === 'doc',
      );
    case 'crm.item-subscribers':
      return (
        row(data) &&
        data.itemId === id &&
        typeof data.subscribedByMe === 'boolean' &&
        Array.isArray(data.userIds) &&
        data.userIds.every(text) &&
        rows(data.users, (r) => text(r.id))
      );
    default:
      return false;
  }
}

export function mockCrmRecord(route: string, role: string, id?: string): unknown {
  if (!Object.hasOwn(crmRecordReads, route) || !knownRole(role) || expected(route as Route, role) !== 200)
    throw Error('No successful CRM record fixture');
  const space = { id, name: 'Workspace', kind: 'open' };
  const boardId = route === 'crm.board-full' ? id : 'board';
  const board = { id: boardId, name: 'Board' };
  const record = {
    id: route === 'crm.item' ? id : 'item',
    name: 'Item',
    boardId,
    groupId: 'group',
    values: {},
  };
  switch (route) {
    case 'crm.admin-usage':
      return {
        seats: { active: 8 },
        workspaces: 1,
        boards: 1,
        items: 1,
        dashboards: 0,
        automations: { total: 0 },
      };
    case 'crm.shell-home':
      return { recents: [], work: [], updates: [] };
    case 'crm.duplicates':
      return { kind: 'contacts', scanned: 0, dismissedCount: 0, canEdit: false, clusters: [], board: null };
    case 'crm.workspace':
      return space;
    case 'crm.workspace-tree':
      return { workspace: space, boards: [{ ...board, workspaceId: id }], folders: [], dashboards: [] };
    case 'crm.board-full':
      return { board, totalItems: 1, items: [record], columns: [], groups: [], views: [], users: [] };
    case 'crm.item':
      return { item: record, board, columns: [], subitems: [], linkedItems: [] };
    case 'crm.item-subscribers':
      return { itemId: id, subscribedByMe: false, userIds: [], users: [] };
    default:
      return [];
  }
}
