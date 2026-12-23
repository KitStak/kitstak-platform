/**
 * UX-05: an organization settings page the person's role does not include shows the shared 403 screen
 * and reads nothing. A page that is switched off, and a mangled audit link, stay a 404.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  role: 'member',
  allows: false,
  coreRoles: true,
  editor: null as unknown,
  auditReader: null as unknown,
  reads: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error('REDIRECT ' + to);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@kitstak/db/request-pool', () => ({ runRequest: (run: unknown) => run }));
vi.mock('@/server/session', () => ({
  requirePageSession: async () => ({ user: { id: 'u1' }, session: { activeOrganizationId: 'o1' } }),
}));
vi.mock('@/server/orgs', () => ({
  listUserOrgs: async () => [],
  resolveActiveOrg: async () => ({ id: 'o1', name: 'Acme', roleString: mocks.role }),
}));
vi.mock('@/server/portal-permissions', () => ({ portalAllows: async () => mocks.allows }));
vi.mock('@/server/role-editor', () => ({
  rolePath: '/settings/organization/roles',
  editorContext: async () => mocks.editor,
  changeRole: vi.fn(),
}));
vi.mock('@/server/audit-history', () => ({
  auditPath: '/settings/organization/audit',
  readHistory: async () => null,
  auditReader: async () => mocks.auditReader,
}));
vi.mock('@kitstak/db/member-roles', async (original) => ({
  ...(await original<typeof import('@kitstak/db/member-roles')>()),
  usesCoreRoles: () => mocks.coreRoles,
}));
// Any read of organization data goes through here.
vi.mock('@/server/db', () => ({
  db: new Proxy(
    {},
    {
      get: (_target, name) => {
        mocks.reads(name);
        throw new Error('read');
      },
    },
  ),
}));

const PAGES = {
  audit: () => import('./audit/page'),
  deliveries: () => import('./deliveries/page'),
  directory: () => import('./directory/page'),
  'directory/catalog': () => import('./directory/catalog/page'),
  roles: () => import('./roles/page'),
  sales: () => import('./sales/page'),
};
type Page = (props: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
const open = async (name: keyof typeof PAGES) =>
  renderToStaticMarkup(
    await ((await PAGES[name]()).default as unknown as Page)({ searchParams: Promise.resolve({}) }),
  );

beforeEach(() => {
  Object.assign(mocks, { role: 'member', allows: false, coreRoles: true, editor: null, auditReader: null });
  mocks.reads.mockClear();
});

describe('organization settings pages for a role that does not include them (UX-05)', () => {
  it.each(Object.keys(PAGES) as (keyof typeof PAGES)[])(
    '%s shows the 403 screen and reads nothing',
    async (name) => {
      const html = await open(name);
      expect(html).toContain('data-testid="page-forbidden"');
      expect(html).toContain('Error 403');
      expect(html).toContain('href="/settings/organization"');
      expect(mocks.reads).not.toHaveBeenCalled();
    },
  );

  it('keeps Sales workflows for an owner: an admin who may update the organization is refused', async () => {
    Object.assign(mocks, { role: 'admin', allows: true });
    expect(await open('sales')).toContain('data-testid="page-forbidden"');
  });

  it('answers 404 for role assignments where Core roles are off', async () => {
    mocks.coreRoles = false;
    await expect(open('roles')).rejects.toThrow('NOT_FOUND');
  });

  it('answers 404 for a mangled audit link of a person who may read the history', async () => {
    mocks.auditReader = { org: {}, userId: 'u1' };
    await expect(open('audit')).rejects.toThrow('NOT_FOUND');
  });
});
