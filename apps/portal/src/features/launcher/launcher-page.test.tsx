/**
 * The launcher shows a tile only for an app the plan opens and the person may open, by the app's
 * own role (CFG-01, T-19 M-4). Live numbers ride only on a tile that shows. Each app's role comes
 * from its bridge resolver, stubbed here per person; the resolvers have their own tests.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { Module } from '@kitstak/entitlements';
import type { LauncherApp } from './app-launcher';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/server/db', () => ({ db: { select: () => ({ from: () => ({ where: async () => [] }) }) } }));
vi.mock('@/server/env', () => ({
  env: {
    NEXT_PUBLIC_CRM_URL: 'https://crm.test',
    NEXT_PUBLIC_WMS_URL: 'https://wms.test',
    NEXT_PUBLIC_PROJECTS_URL: 'https://projects.test',
    NEXT_PUBLIC_PULSE_URL: 'https://pulse.test',
    NEXT_PUBLIC_CREW_URL: 'https://crew.test',
    NEXT_PUBLIC_LEDGER_URL: 'https://ledger.test',
  },
}));

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const state = {
  launcher: true,
  search: true,
  ask: [] as Module[],
  orgRole: 'member',
  modules: [] as Module[],
  viewOnly: [] as Module[],
  devAllowAll: false,
};

vi.mock('@/server/session', () => ({
  requirePageSession: async () => ({
    user: { id: USER_ID, name: 'Sam Rivera', email: 'sam@example.test' },
    session: { activeOrganizationId: ORG_ID },
  }),
}));
vi.mock('@/server/orgs', () => ({
  listUserOrgs: async () => [],
  resolveActiveOrg: async () => ({
    id: ORG_ID,
    name: 'Acme',
    slug: 'acme',
    logo: null,
    role: state.orgRole.split(',')[0],
    roleString: state.orgRole,
  }),
}));
vi.mock('@/server/signup', () => ({ wasInOrganization: async () => true }));
vi.mock('@/server/billing/context', () => ({ getBillingContext: async () => null }));
vi.mock('@/server/entitlements', () => ({
  getOrgPlan: async () => ({
    devAllowAll: state.devAllowAll,
    controls: { launcher: state.launcher, search: state.search, ask: state.ask },
    modules: state.modules.map((module) => ({
      module,
      entitled: true,
      badge: state.viewOnly.includes(module) ? 'view_only' : 'active',
      plan: { access: state.viewOnly.includes(module) ? 'read_only' : 'full' },
    })),
    state: { phase: 'active', trial: null, pastDue: null, trialEligible: false },
  }),
}));
vi.mock('@/server/search-hints', () => ({ getSearchHintNames: async () => ({}) }));
vi.mock('@/lib/search-hints', () => ({ buildSearchHints: () => [] }));

const projectsCounts = vi.fn(async () => ({ projects: 9, programs: 4, label: '9 projects · 4 programs' }));
vi.mock('@/server/onboarding', () => ({ getProjectsCardCounts: projectsCounts }));

const roles = vi.hoisted(() => ({
  pulse: 'none' as string,
  crew: 'none' as string,
  crewLinked: null as string | null,
  crewSites: null as string[] | null,
  ledger: 'none' as string,
  fail: false,
  /** The org's warehouse schema; null before one is set up. */
  wmsSchema: 'wms_0123456789abcdef0123456789abcdef' as string | null,
  /** Whether the person has an active profile in it. */
  wmsProfile: true,
  wmsFail: false,
}));
const crewSummary = vi.fn(async () => ({ available: true, onSiteNow: 12, weeksToApprove: 2 }));
const moneyTiles = vi.fn(async () => ({
  available: true,
  seesAr: true,
  seesAp: true,
  owedToYouCents: '1240000',
  pastDueCents: '0',
  pastDueCount: 0,
  billsDueSoonCents: '0',
  billsDueSoonCount: 0,
  billsPastDueCount: 0,
}));
const boom = async () => {
  throw new Error('role read failed');
};
vi.mock('@kitstak/pulse-bridge', () => ({
  resolvePulseAccess: async () => (roles.fail ? boom() : { role: roles.pulse }),
}));
vi.mock('@kitstak/crew-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/crew-bridge')>()),
  getPortalSummary: crewSummary,
  resolveCrewAccess: async () =>
    roles.fail ? boom() : { role: roles.crew, siteIds: roles.crewSites, linkedPersonId: roles.crewLinked },
}));
vi.mock('@kitstak/ledger-bridge', () => ({
  getMoneyTiles: moneyTiles,
  resolveLedgerAccess: async () => (roles.fail ? boom() : { role: roles.ledger }),
}));

vi.mock('@kitstak/db/wms-tenants', () => ({ findWmsTenantSchema: async () => roles.wmsSchema }));
// The profile read is stubbed; the setup rule is the real one the WMS uses (@kitstak/db/wms-access).
vi.mock('@/server/wms-access', () => ({
  wmsWarehouseOpens: async () => {
    if (roles.wmsFail) throw new Error('profile read failed');
    return roles.wmsProfile;
  },
}));

const AppLauncher = vi.hoisted(() => () => null);
vi.mock('./app-launcher', () => ({ AppLauncher }));
vi.mock('./create-org-form', () => ({ CreateOrgForm: () => null }));
vi.mock('@/features/shell/logo', () => ({ LogoMark: () => null }));

const { default: LauncherPage } = await import('@/app/(app)/page');

const ALL: Module[] = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];

/** The tiles the page hands the launcher. None when it shows the "no apps" box instead. */
async function tiles(): Promise<readonly LauncherApp[]> {
  const element = (await LauncherPage()) as ReactElement<{ apps?: readonly LauncherApp[] }>;
  return element.type === AppLauncher ? (element.props.apps ?? []) : [];
}
/** The names of the components in the page's empty state section. */
async function emptyState(): Promise<readonly string[]> {
  const element = (await LauncherPage()) as ReactElement<{ children?: unknown }>;
  const children = [element.props.children].flat() as ReactElement[];
  return children.map((child) => (typeof child?.type === 'function' ? child.type.name : String(child?.type)));
}
const modulesOf = (apps: readonly LauncherApp[]) => apps.map((app) => app.module);
const tile = (apps: readonly LauncherApp[], module: Module) => apps.find((app) => app.module === module);

beforeEach(() => {
  state.orgRole = 'member';
  state.launcher = true;
  state.search = true;
  state.ask = [];
  state.modules = [...ALL];
  state.viewOnly = [];
  state.devAllowAll = false;
  Object.assign(roles, {
    pulse: 'none',
    crew: 'none',
    crewLinked: null,
    crewSites: null,
    ledger: 'none',
    fail: false,
    wmsSchema: 'wms_0123456789abcdef0123456789abcdef',
    wmsProfile: true,
    wmsFail: false,
  });
  projectsCounts.mockClear();
  crewSummary.mockClear();
  moneyTiles.mockClear();
});

describe('launcher tiles by app role', () => {
  test('a member with role none in Pulse, Crew and Ledger sees none of those tiles', async () => {
    const apps = await tiles();
    expect(modulesOf(apps)).toEqual(['crm', 'wms', 'projects']);
  });

  test('a member with role none reads no Crew or Ledger numbers', async () => {
    await tiles();
    expect(crewSummary).not.toHaveBeenCalled();
    expect(moneyTiles).not.toHaveBeenCalled();
  });

  test('a member with a role in each app sees each tile, with its numbers', async () => {
    Object.assign(roles, { pulse: 'viewer', crew: 'supervisor', ledger: 'submitter' });
    const apps = await tiles();
    expect(modulesOf(apps)).toEqual(ALL);
    expect(tile(apps, 'crew')?.tagline).toBe('12 people on site now, 2 weeks to approve');
    expect(tile(apps, 'crew')?.href).toBe('https://crew.test');
    expect(tile(apps, 'pulse')?.href).toBe('https://pulse.test');
    expect(moneyTiles).toHaveBeenCalledOnce();
  });

  test('a role in one app shows only that tile', async () => {
    roles.pulse = 'manager';
    expect(modulesOf(await tiles())).toEqual(['crm', 'wms', 'projects', 'pulse']);
  });

  test('an owner sees every app the plan opens', async () => {
    state.orgRole = 'owner';
    Object.assign(roles, { pulse: 'owner', crew: 'owner', ledger: 'owner' });
    expect(modulesOf(await tiles())).toEqual(ALL);
  });

  test('an app the plan does not open shows no tile, whatever the role', async () => {
    state.orgRole = 'owner';
    state.modules = ['crm', 'pulse'];
    Object.assign(roles, { pulse: 'owner', crew: 'owner', ledger: 'owner' });
    expect(modulesOf(await tiles())).toEqual(['crm', 'pulse']);
    expect(crewSummary).not.toHaveBeenCalled();
    expect(moneyTiles).not.toHaveBeenCalled();
  });

  test('a role that cannot be read hides the tile and its numbers', async () => {
    roles.fail = true;
    expect(modulesOf(await tiles())).toEqual(['crm', 'wms', 'projects']);
    expect(crewSummary).not.toHaveBeenCalled();
    expect(moneyTiles).not.toHaveBeenCalled();
  });

  test('a person linked to a Crew person with role none gets My work, without the org numbers', async () => {
    roles.crewLinked = '00000000-0000-4000-8000-000000000003';
    const apps = await tiles();
    expect(tile(apps, 'crew')?.href).toBe('https://crew.test/me');
    expect(tile(apps, 'crew')?.tagline).toBe('People, shifts and the time clock');
    expect(crewSummary).not.toHaveBeenCalled();
  });

  test('a warehouse only person with no Crew role sees only the WMS', async () => {
    state.orgRole = 'warehouse';
    expect(modulesOf(await tiles())).toEqual(['wms']);
  });
});

// DYN-12: the launcher follows the plan. A view only app keeps its tile and says so; an app in full says nothing.
describe('the plan note on a tile', () => {
  test('a view only app keeps its tile and reads View only, and an app in full has no note', async () => {
    state.viewOnly = ['crm'];
    const apps = await tiles();
    expect(modulesOf(apps)).toEqual(['crm', 'wms', 'projects']);
    expect(tile(apps, 'crm')?.planNote).toEqual({
      tone: 'danger',
      text: 'View only. Ask your organization owner to pick a plan.',
    });
    expect(tile(apps, 'crm')?.href).toBe('https://crm.test');
    expect(tile(apps, 'wms')?.planNote).toBeNull();
    expect(tile(apps, 'projects')?.planNote).toBeNull();
  });

  test('a view only app the person has no role in still shows no tile and no note', async () => {
    state.viewOnly = ['pulse'];
    expect(tile(await tiles(), 'pulse')).toBeUndefined();
  });
});

describe('the WMS tile', () => {
  test('a member with no profile in the warehouse sees no WMS tile', async () => {
    roles.wmsProfile = false;
    expect(modulesOf(await tiles())).toEqual(['crm', 'projects']);
  });

  test('a profile that cannot be read hides the WMS tile', async () => {
    roles.wmsFail = true;
    expect(modulesOf(await tiles())).toEqual(['crm', 'projects']);
  });

  test('before a warehouse is set up, an owner sees the WMS tile and a member does not', async () => {
    roles.wmsSchema = null;
    expect(modulesOf(await tiles())).toEqual(['crm', 'projects']);
    state.orgRole = 'owner';
    expect(modulesOf(await tiles())).toContain('wms');
    state.orgRole = 'admin,billing';
    expect(modulesOf(await tiles())).toContain('wms');
  });

  test('a view only plan with no warehouse shows no WMS tile, even to an owner', async () => {
    // The WMS offers no setup while the plan is view only, so the tile would lead nowhere.
    roles.wmsSchema = null;
    state.orgRole = 'owner';
    state.viewOnly = ['wms'];
    expect(modulesOf(await tiles())).not.toContain('wms');
  });

  test('a view only plan still shows the WMS tile to a person with a profile in its warehouse', async () => {
    state.viewOnly = ['wms'];
    expect(modulesOf(await tiles())).toContain('wms');
  });

  test('under the dev switch a view only plan opens in full, so an owner may set up a warehouse', async () => {
    roles.wmsSchema = null;
    state.orgRole = 'owner';
    state.viewOnly = ['wms'];
    state.devAllowAll = true;
    expect(modulesOf(await tiles())).toContain('wms');
  });
});

describe('the Projects card counts', () => {
  const USER = '00000000-0000-4000-8000-000000000002';

  test('a guest gets counts over only the projects they may see', async () => {
    state.orgRole = 'guest';
    const apps = await tiles();
    expect(modulesOf(apps)).toContain('projects');
    expect(projectsCounts).toHaveBeenCalledWith(expect.any(String), { role: 'guest', userId: USER });
  });

  test('an owner and a member count by their own role', async () => {
    state.orgRole = 'owner';
    await tiles();
    expect(projectsCounts).toHaveBeenLastCalledWith(expect.any(String), { role: 'owner', userId: USER });
    state.orgRole = 'member';
    await tiles();
    expect(projectsCounts).toHaveBeenLastCalledWith(expect.any(String), { role: 'member', userId: USER });
  });
});

describe('the empty launcher', () => {
  test('apps on the plan but none this person may open: they are told to ask for a role', async () => {
    state.modules = ['pulse', 'crew', 'ledger'];
    expect(await emptyState()).toContain('NoAppAccess');
  });

  test('nothing on the plan: the plan message stays', async () => {
    state.modules = [];
    expect(await emptyState()).toContain('NoAppsOnPlan');
  });
});

describe('the Crew tile numbers', () => {
  test('a lead gets the tile without the org wide numbers', async () => {
    roles.crew = 'lead';
    const apps = await tiles();
    expect(tile(apps, 'crew')?.tagline).toBe('People, shifts and the time clock');
    expect(crewSummary).not.toHaveBeenCalled();
  });

  test('a supervisor tied to sites gets the tile without the org wide numbers', async () => {
    Object.assign(roles, { crew: 'supervisor', crewSites: ['00000000-0000-4000-8000-000000000009'] });
    const apps = await tiles();
    expect(tile(apps, 'crew')?.tagline).toBe('People, shifts and the time clock');
    expect(crewSummary).not.toHaveBeenCalled();
  });

  test('a viewer sees who is on site but not the weeks to approve', async () => {
    roles.crew = 'viewer';
    expect(tile(await tiles(), 'crew')?.tagline).toBe('12 people on site now');
  });
});

test('a disabled launcher skips tile and hint reads', async () => {
  state.launcher = false;
  await expect(LauncherPage()).rejects.toThrow('redirect /settings/account');
  expect(projectsCounts).not.toHaveBeenCalled();
});

test('a disabled search hides hints and unavailable providers never advertise Ask', async () => {
  state.search = false;
  state.ask = ['pulse', 'ledger'];
  const page = await LauncherPage();
  expect(page.props).toMatchObject({ searchEnabled: false, askEnabled: false, searchHints: [] });
});
