import type { Read } from './ci-paired';

const get = (path: string, permission: string) => ({
  app: 'crm' as const,
  path: '/api/v1/' + path,
  permission,
});

// Only side-effect-free reads. In particular, trash can sweep expired records and
// setup-guide records a visit even when called with GET.
export const crmReads = {
  'crm.admin-audit': get('admin/audit?limit=5', 'audit:read'),
  'crm.admin-users': get('admin/users', 'member:update'),
  'crm.archive': get('archive', 'board:read'),
  'crm.automation-usage': get('automation-center/usage', 'automation:read'),
  'crm.board-templates': get('boards/templates', 'board:read'),
  'crm.crm-boards': get('crm/boards', 'board:read'),
  'crm.accounts': get('crm/accounts', 'item:read'),
  'crm.contacts': get('crm/contacts', 'item:read'),
  'crm.dashboard-sources': get('dashboard-data/sources', 'dashboard:read'),
  'crm.dashboards': get('dashboards', 'dashboard:read'),
  'crm.inbox': get('inbox?limit=5', 'update:read'),
  'crm.inbox-boards': get('inbox/boards', 'update:read'),
  'crm.my-work': get('my-work', 'item:read'),
  'crm.notifications': get('notifications?limit=5', 'org:read'),
  'crm.unread': get('notifications/unread-count', 'org:read'),
  'crm.profile': get('profile', 'org:read'),
  'crm.recents': get('recents?limit=5', 'org:read'),
  'crm.search': get('search?q=demo&limit=5', 'item:read'),
  'crm.folder-icons': get('shell/folders/icons', 'workspace:read'),
  'crm.shell-search': get('shell/search?q=demo&type=boards&limit=5', 'item:read'),
  'crm.wizard-templates': get('wizards/templates', 'board:read'),
} as const;

export function crmChecks(role: string): Read[] {
  if (!/^(owner|admin|member[1-4]|viewer|guest)$/.test(role)) throw Error('Unknown CRM fixture role');
  return (Object.keys(crmReads) as (keyof typeof crmReads)[]).map((route): Read => {
    switch (crmReads[route].permission) {
      case 'audit:read':
      case 'member:update':
        return [route, role === 'owner' || role === 'admin' ? 200 : 403];
      case 'automation:read':
      case 'workspace:read':
      case 'dashboard:read':
        return [route, role === 'guest' ? 403 : 200];
      default:
        return [route, 200];
    }
  });
}

function row(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const text = (v: unknown) => typeof v === 'string' && v.length > 0;
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const rows = (v: unknown, ...fields: string[]) =>
  Array.isArray(v) && v.every((item) => row(item) && fields.every((key) => text(item[key])));
const named = (v: unknown) => rows(v, 'id', 'name');
const groups = ['items', 'boards', 'dashboards', 'people', 'workspaces'];

export function validCrmRead(route: string, data: unknown, email?: string, role?: string): boolean {
  switch (route) {
    case 'crm.admin-audit':
      return rows(data, 'id', 'action');
    case 'crm.admin-users':
      return (
        row(data) &&
        rows(data.users, 'memberId', 'userId', 'role') &&
        Array.isArray(data.users) &&
        data.users.length > 0 &&
        rows(data.invitations, 'id', 'role')
      );
    case 'crm.archive':
      return rows(data, 'id', 'boardId', 'archivedAt');
    case 'crm.automation-usage':
      return (
        row(data) &&
        text(data.monthStart) &&
        count(data.runsThisMonth) &&
        count(data.failuresThisMonth) &&
        Array.isArray(data.daily) &&
        data.daily.length === data.daysInMonth &&
        data.daily.length >= 28 &&
        data.daily.length <= 31 &&
        data.daily.every(count) &&
        rows(data.automations, 'id', 'boardId')
      );
    case 'crm.board-templates':
    case 'crm.wizard-templates':
      return Array.isArray(data) && data.length > 0 && named(data);
    case 'crm.crm-boards':
      return row(data) && row(data.primary) && named(Object.values(data.primary)) && named(data.dealBoards);
    case 'crm.contacts':
    case 'crm.accounts':
      return (
        row(data) &&
        data.kind === route.slice(4) &&
        Array.isArray(data.rows) &&
        named(data.rows) &&
        (data.board === null
          ? data.rows.length === 0
          : row(data.board) && text(data.board.id) && data.board.kind === data.kind)
      );
    case 'crm.dashboard-sources':
      return row(data) && named(data.boards) && rows(data.users, 'id');
    case 'crm.dashboards':
    case 'crm.inbox-boards':
      return named(data);
    case 'crm.inbox':
      return rows(data, 'boardId', 'itemId', 'lastActivityAt');
    case 'crm.my-work':
      return (
        row(data) &&
        typeof data.truncated === 'boolean' &&
        named(data.boards) &&
        rows(data.items, 'id', 'boardId')
      );
    case 'crm.notifications':
      return rows(data, 'id', 'kind', 'createdAt');
    case 'crm.unread':
      return row(data) && count(data.unreadCount);
    case 'crm.profile':
      return (
        row(data) &&
        row(data.user) &&
        text(data.user.id) &&
        text(data.user.email) &&
        data.user.email === email &&
        text(data.role) &&
        data.role === (/^member[1-4]$/.test(role ?? '') ? 'member' : role) &&
        row(data.prefs)
      );
    case 'crm.recents':
      return rows(data, 'entityId', 'entityType', 'visitedAt');
    case 'crm.search':
      return rows(data, 'id', 'type', 'title');
    case 'crm.folder-icons':
      return (
        row(data) &&
        Object.entries(data).every(
          ([id, icon]) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) && text(icon),
        )
      );
    case 'crm.shell-search': {
      if (!row(data) || data.query !== 'demo' || !row(data.more)) return false;
      const more = data.more;
      return groups.every(
        (key) =>
          rows(data[key], 'id') &&
          typeof more[key] === 'boolean' &&
          (key === 'boards' || (Array.isArray(data[key]) && data[key].length === 0)),
      );
    }
    default:
      return false;
  }
}
