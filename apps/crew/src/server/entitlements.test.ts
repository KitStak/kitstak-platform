/**
 * The plan gate (docs/crew/SPEC.md 3.4, launched 2026-12-02): `orgCrewAccess` reads the `crew`
 * entitlement like Pulse reads `pulse`, and every gated surface goes through it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isModule } from '@kitstak/entitlements';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const moduleAccess = vi.hoisted(() => ({
  value: 'locked' as 'full' | 'read_only' | 'locked',
  calls: [] as string[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string) => {
    moduleAccess.calls.push(`${orgId}:${module}`);
    return moduleAccess.value;
  },
}));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, run: () => unknown) => run() }));

const { orgCrewAccess } = await import('./entitlements');

const SRC = path.resolve(__dirname, '..');
const org = { id: '11111111-1111-4111-8111-111111111111', slug: 'kitstak' };
const prod = (extra: Record<string, string> = {}) =>
  ({ NODE_ENV: 'production', ...extra }) as unknown as NodeJS.ProcessEnv;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe('orgCrewAccess', () => {
  beforeEach(() => {
    moduleAccess.value = 'locked';
    moduleAccess.calls = [];
  });

  it('enforces the plan in development and test when the allow all switch is unset', async () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(await orgCrewAccess(org, { NODE_ENV } as unknown as NodeJS.ProcessEnv)).toBe('locked');
      expect(
        await orgCrewAccess(org, {
          NODE_ENV,
          ENTITLEMENTS_DEV_ALLOW_ALL: '',
        } as unknown as NodeJS.ProcessEnv),
      ).toBe('locked');
    }
    expect(moduleAccess.calls).toHaveLength(4);
    expect(new Set(moduleAccess.calls)).toEqual(new Set([`${org.id}:crew`]));
  });

  it('only 1 or true opens the gate; anything else enforces it', async () => {
    expect(
      await orgCrewAccess(org, {
        NODE_ENV: 'development',
        ENTITLEMENTS_DEV_ALLOW_ALL: 'false',
      } as unknown as NodeJS.ProcessEnv),
    ).toBe('locked');
    expect(
      await orgCrewAccess(org, {
        NODE_ENV: 'development',
        ENTITLEMENTS_DEV_ALLOW_ALL: '1',
      } as unknown as NodeJS.ProcessEnv),
    ).toBe('full');
    expect(moduleAccess.calls).toEqual([`${org.id}:crew`]);
  });

  it('in production answers what the crew entitlement says: full, view only or locked', async () => {
    for (const value of ['full', 'read_only', 'locked'] as const) {
      moduleAccess.value = value;
      expect(await orgCrewAccess(org, prod())).toBe(value);
    }
    expect(new Set(moduleAccess.calls)).toEqual(new Set([`${org.id}:crew`]));
  });

  it('opens every org when ENTITLEMENTS_DEV_ALLOW_ALL is true, even in production', async () => {
    expect(await orgCrewAccess(org, prod({ ENTITLEMENTS_DEV_ALLOW_ALL: 'true' }))).toBe('full');
    expect(moduleAccess.calls).toEqual([]);
  });
});

describe('every gate goes through orgCrewAccess', () => {
  const files = walk(SRC);
  const read = (relative: string) => fs.readFileSync(path.join(SRC, relative), 'utf8');

  it('only src/server/entitlements.ts reads the crew entitlement', () => {
    const callers = files
      .filter((file) => /getModuleAccess\(/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file).replace(/\\/g, '/'));
    expect(callers).toEqual(['server/entitlements.ts']);
  });

  it('the (app) layout, route handlers and server actions use the gate', () => {
    expect(read('features/shell/shell-frame.tsx')).toContain('orgCrewAccess(context.org)');
    expect(read('app/(app)/layout.tsx')).toContain('<LockedFrame lock={shell.lock}');
    expect(read('server/http/api.ts')).toContain('assertPlanAllows(context.org');
    expect(read('server/actions/_action.ts')).toContain('assertPlanAllows(context.org');
    expect(read('server/plan-gate.ts')).toContain('orgCrewAccess(org)');
    // Pages render in parallel with the layout, so each one checks the gate itself.
    expect(read('server/page.ts')).toContain('orgCrewAccess(context.org)');
  });

  it('the lock screen links to Portal billing with Crew turned on', () => {
    expect(read('features/shell/locked-frame.tsx')).toContain('<PlanLockScreen app="crew"');
    expect(read('features/shell/shell-frame.tsx')).toContain(
      "crewBillingLink({ to: 'add', product: 'crew' }",
    );
  });

  it('every signed in API route under /api/v1 uses apiRoute, csvRoute, apiUploadRoute or apiFileRoute (and so the gate)', () => {
    // cron: the scheduler, bearer token only, no signed in user (it works each workspace in its own scope).
    const routes = files.filter(
      (file) =>
        /[\\/]app[\\/]api[\\/]v1[\\/].*route\.ts$/.test(file) &&
        !/[\\/](agency|agent|kiosk|cron)[\\/]/.test(file),
    );
    expect(routes.length).toBeGreaterThan(0);
    for (const file of routes)
      expect(fs.readFileSync(file, 'utf8'), file).toMatch(
        /\b(apiRoute|csvRoute|apiUploadRoute|apiFileRoute)(<[^>]*>)?\(/,
      );
    // Each of the four wrappers hands its call to the shared runner (`@kitstak/auth/route-runner`),
    // and the runner asks the gate the binding names before the permission check and the handler.
    const api = read('server/http/api.ts');
    expect(api.match(/\broutes\.handle\(\{/g)?.length).toBe(4);
    expect(api.match(/assertPlanAllows\(context\.org/g)?.length).toBe(1);
    expect(api).toContain('assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind),');
    const runner = read('../../../packages/auth/src/route-runner.ts');
    expect(
      runner.match(/await runner\.assertPlanAllows\(context, \{ write: call\.write\(\) \}\);/g),
    ).toHaveLength(1);
    expect(runner.indexOf('await runner.assertPlanAllows(')).toBeLessThan(runner.indexOf('call.authorize('));
    expect(runner.indexOf('await runner.assertPlanAllows(')).toBeLessThan(runner.indexOf('call.handler('));
  });

  it('the agent endpoint (API tokens) asks the gate about the org of the token', () => {
    for (const route of ['app/api/v1/agent/route.ts', 'app/api/v1/agent/[action]/route.ts'])
      expect(read(route)).toContain("from '@/server/agent/endpoint'");
    expect(read('server/agent/endpoint.ts')).toContain('assertPlanAllows({ id: orgId');
  });

  it('the public agency link checks the gate of the link workspace (locked answers "not active", view only "paused")', () => {
    expect(read('app/api/v1/agency/[token]/route.ts')).toContain('submitAgencyRows(');
    expect(read('app/join/a/[token]/page.tsx')).toContain('readPublicLink(');
    expect(read('server/domain/agency-public.ts')).toContain(
      'orgCrewAccess({ id: row.orgId, slug: row.orgSlug })',
    );
  });

  it('the public kiosk endpoints and page check the gate of the device workspace (locked answers "not active", view only "paused")', () => {
    for (const route of ['state', 'identify', 'punch', 'photo'])
      expect(read(`app/api/v1/kiosk/${route}/route.ts`)).toContain('kioskRoute(');
    expect(read('server/domain/kiosk-public.ts')).toContain(
      'orgCrewAccess({ id: row.device.orgId, slug: row.orgSlug })',
    );
    expect(read('app/kiosk/t/[token]/page.tsx')).toContain('lookupDevice(');
  });

  it('every server action file runs through runAction (and so the gate)', () => {
    const actions = files.filter((file) => /[\\/]server[\\/]actions[\\/](?!_action)[^\\/]+\.ts$/.test(file));
    for (const file of actions) expect(fs.readFileSync(file, 'utf8'), file).toContain('runAction(');
  });

  it.skipIf(!isModule('crew'))('at launch Crew no longer calls previewAccess', () => {
    expect(isModule('crew')).toBe(true);
    expect(files.some((file) => /previewAccess\(/.test(fs.readFileSync(file, 'utf8')))).toBe(false);
  });
});
