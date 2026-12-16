import type { MockRequest } from './ci-mock';

// Independent fixture permissions and URLs. Reject additions until the fixture
// and the corresponding expected response have been reviewed.
export function crmMock({ url, email, init }: MockRequest): Response {
  const alias = /^(maya|daniel|sofia|liam|hannah|ethan|aisha|lucas)@northwind-robotics\.example$/.exec(
    email,
  )?.[1];
  if (!alias || init.method !== 'GET') throw Error('Unexpected CRM fixture or method');
  const guest = alias === 'lucas';
  const admin = alias === 'maya' || alias === 'daniel';
  const deny = () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
  const ok = (data: unknown) => Response.json({ data });
  const board = { id: 'board', name: 'Customers' };
  const at = '2026-11-01T00:00:00.000Z';
  switch (url.pathname + url.search) {
    case '/api/v1/admin/audit?limit=5':
      return admin ? ok([{ id: 'audit', action: 'board.created' }]) : deny();
    case '/api/v1/admin/users':
      return admin ? ok({ users: [{ memberId: 'm', userId: 'u', role: 'owner' }], invitations: [] }) : deny();
    case '/api/v1/archive':
      return ok([]);
    case '/api/v1/automation-center/usage':
      return guest
        ? deny()
        : ok({
            monthStart: at,
            daysInMonth: 30,
            runsThisMonth: 0,
            failuresThisMonth: 0,
            daily: Array(30).fill(0),
            automations: [],
          });
    case '/api/v1/boards/templates':
    case '/api/v1/wizards/templates':
      return ok([{ id: 'sales', name: 'Sales' }]);
    case '/api/v1/crm/boards':
      return ok({ primary: guest ? {} : { accounts: board }, dealBoards: [] });
    case '/api/v1/crm/contacts':
    case '/api/v1/crm/accounts': {
      const kind = url.pathname.split('/').at(-1);
      return ok({
        kind,
        board: guest ? null : { ...board, kind },
        rows: guest ? [] : [{ id: 'record', name: 'Demo' }],
      });
    }
    case '/api/v1/dashboard-data/sources':
      return guest ? deny() : ok({ boards: [board], users: [{ id: 'user' }] });
    case '/api/v1/dashboards':
      return guest ? deny() : ok([{ id: 'dashboard', name: 'Sales' }]);
    case '/api/v1/inbox?limit=5':
      return ok(guest ? [] : [{ boardId: 'board', itemId: 'item', lastActivityAt: at }]);
    case '/api/v1/inbox/boards':
      return ok(guest ? [] : [board]);
    case '/api/v1/my-work':
      return ok({ boards: [], items: [], truncated: false });
    case '/api/v1/notifications?limit=5':
      return ok([{ id: 'notice', kind: 'mention', createdAt: at }]);
    case '/api/v1/notifications/unread-count':
      return ok({ unreadCount: 0 });
    case '/api/v1/profile':
      return ok({
        user: { id: alias, email },
        role:
          alias === 'maya'
            ? 'owner'
            : admin
              ? 'admin'
              : guest
                ? 'guest'
                : alias === 'aisha'
                  ? 'viewer'
                  : 'member',
        prefs: {},
      });
    case '/api/v1/recents?limit=5':
      return ok([]);
    case '/api/v1/search?q=demo&limit=5':
      return ok(guest ? [] : [{ id: 'board', type: 'board', title: 'Demo' }]);
    case '/api/v1/shell/folders/icons':
      return guest ? deny() : ok({});
    case '/api/v1/shell/search?q=demo&type=boards&limit=5':
      return ok({
        query: 'demo',
        items: [],
        boards: guest ? [] : [board],
        dashboards: [],
        people: [],
        workspaces: [],
        more: { items: false, boards: false, dashboards: false, people: false, workspaces: false },
      });
    default:
      throw Error('Unexpected CRM read');
  }
}
