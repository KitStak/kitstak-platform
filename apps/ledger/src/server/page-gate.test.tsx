/**
 * The plan gate on every page (docs/ledger/SPEC.md 3.1). Next renders a page in parallel with its
 * layout, so the lock screen of the layout does not stop the page under it. A workspace without
 * Ledger in its plan must read nothing and send no page content: every (app) page, with its locked
 * org, renders to null and touches no Ledger table. The entitlement read is stubbed to `locked`.
 */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { isValidElement, type ReactNode } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const touched = vi.hoisted(() => ({ reads: [] as string[] }));

vi.mock('@/server/db', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  db: new Proxy(
    {},
    {
      get(_target, property) {
        touched.reads.push(String(property));
        throw new Error(`A locked page reached the database (${String(property)}).`);
      },
    },
  ),
}));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async () => 'locked',
}));
vi.mock('@/server/auth', () => ({ auth: { api: { getSession: async () => null } } }));
vi.mock('@/server/session', async () => {
  const org = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Locked Co',
    slug: 'locked-co',
    logo: null,
    role: 'owner',
    roleString: 'owner',
  };
  const context = {
    session: {},
    user: {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Owner',
      email: 'o@locked.example',
      image: null,
    },
    org,
    orgRole: 'owner',
    orgs: [org],
  };
  return {
    requirePageContext: async () => context,
    getContext: async () => context,
    getSession: async () => context.session,
  };
});

const APP = path.resolve(__dirname, '../app/(app)');

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? pages(full) : name === 'page.tsx' ? [full] : [];
  });
}

const ID = '00000000-0000-4000-8000-0000000000aa';
const PARAMS = {
  ref: ID,
  id: ID,
  number: 'JE-1',
  accountId: ID,
  batchId: ID,
  month: '2026-10',
  slug: 'trial-balance',
  section: 'general',
};

/** Runs a page and the server components it returns until something is drawn, or nothing is. */
async function drawn(node: ReactNode | Promise<ReactNode>): Promise<ReactNode> {
  const value = await node;
  if (value === null || value === undefined || value === false) return null;
  if (isValidElement(value) && typeof value.type === 'function')
    return drawn((value.type as (props: unknown) => ReactNode)(value.props));
  return value;
}

describe('the plan gate on pages', () => {
  beforeAll(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterAll(() => vi.unstubAllEnvs());

  const files = pages(APP);

  it('finds every page', () => expect(files.length).toBeGreaterThan(35));

  it.each(
    files.map((file) => [path.relative(APP, file).split(path.sep).join('/') || 'page.tsx', file] as const),
  )(
    '%s renders nothing and reads nothing for a locked workspace',
    async (_name, file) => {
      touched.reads.length = 0;
      const page = (await import(/* @vite-ignore */ file)) as {
        default: (props: unknown) => Promise<ReactNode>;
      };
      const result = await drawn(
        page.default({ params: Promise.resolve(PARAMS), searchParams: Promise.resolve({}) }),
      ).catch((error: unknown) => error);
      expect(touched.reads).toEqual([]);
      expect(result).toBeNull();
    },
    30_000,
  );
});
