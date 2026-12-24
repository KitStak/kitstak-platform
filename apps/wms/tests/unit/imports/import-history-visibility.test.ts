/**
 * F-229: import history follows the reader's clients. A person limited to some clients sees the
 * imports they uploaded; a person with every client sees them all, whatever the header has selected.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userProfiles } from '@kitstak/db/schema';
import type { AppDb } from '@/server/api/db';
import { importBatches, importRows } from '@/server/db/schema';
import { seededDb, type SeededDb } from '../foundation-f3/fixtures';

let current: SeededDb;
vi.mock('@/server/api/db', () => {
  const get = async (): Promise<AppDb> => current.db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
const page = vi.hoisted(() => ({ user: null as unknown, recent: [] as string[] }));
vi.mock('@/components/integrations/imports-recent', () => ({
  ImportsRecentList: ({ rows }: { rows: { id: string }[] }) => {
    page.recent = rows.map((row) => row.id);
    return null;
  },
}));
vi.mock('@/server/auth/session', async (original) => ({
  ...(await original<typeof import('@/server/auth/session')>()),
  getSessionUser: async () => page.user,
}));

const FILES_DIR = mkdtempSync(join(tmpdir(), 'ks-import-history-'));
process.env.KITSTAK_FILES_DIR = FILES_DIR;

const { signInCookieForUser, forgetSignInCookies } = await import('../../setup/auth-session');
const { resolveSession } = await import('@/server/auth/session-store');
const { fileStore } = await import('@/server/files');
const historyRoute = await import('@/app/api/imports/[key]/route');
const batchRoute = await import('@/app/api/imports/batches/[id]/route');
const fileRoute = await import('@/app/api/files/[id]/route');
const { default: ImportsHubPage } = await import('@/app/(app)/imports/page');

const BASE = 'http://localhost:3000';
let own: { id: string; errorFileId: string };
let other: { id: string; errorFileId: string };

/** The kind of file does not matter here, so both are small PDFs. */
async function addImport(uploadedBy: string, name: string) {
  const store = fileStore();
  const bytes = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
  const original = await store.store(current.db, { name, bytes, purpose: 'attachment', uploadedBy });
  const [batch] = await current.db
    .insert(importBatches)
    .values({
      importKey: 'locations',
      status: 'Partially Successful',
      masterRowCount: 1,
      errorCount: 1,
      fileId: original.id,
      uploadedBy,
    })
    .returning();
  const errors = await store.store(current.db, {
    name: `errors-${name}`,
    bytes,
    purpose: 'attachment',
    uploadedBy,
    ownerEntityType: 'import_batch',
    ownerEntityId: batch!.id,
  });
  await current.db
    .update(importBatches)
    .set({ errorFileId: errors.id })
    .where(eq(importBatches.id, batch!.id));
  await current.db
    .insert(importRows)
    .values({ batchId: batch!.id, rowNumber: 2, success: false, data: '{}' });
  return { id: batch!.id, errorFileId: errors.id };
}

beforeEach(async () => {
  current = await seededDb();
  own = await addImport(current.ids.admin, 'own.pdf');
  other = await addImport(current.ids.operator, 'other.pdf');
}, 180_000);
afterEach(async () => {
  vi.unstubAllEnvs();
  forgetSignInCookies(current.db);
  await current.close();
});
afterAll(() => rmSync(FILES_DIR, { recursive: true, force: true }));

type Scopes = Record<'warehouse' | 'client', 'all' | readonly string[]>;

async function grantCoreAdmin(scopes: Scopes) {
  await current.pg.query("DELETE FROM core.member_roles WHERE user_id=$1 AND app='wms'", [current.ids.admin]);
  await current.pg.query(
    `INSERT INTO core.member_roles(org_id,user_id,app,template,scopes)
     SELECT organization_id,user_id,'wms','wms.admin',$2 FROM core.member WHERE user_id=$1`,
    [current.ids.admin, scopes],
  );
}

type Handler = (
  request: NextRequest,
  segment: { params: Promise<Record<string, string>> },
) => Promise<Response>;

/** What each read gives the person: history, its total, details and error file by import, the hub. */
async function reads(cookie: string, clientId?: string) {
  const headers = {
    host: 'localhost:3000',
    cookie: clientId ? `${cookie}; ks_ctx_client=${clientId}` : cookie,
  };
  const get = async (route: { GET: unknown }, path: string, params: Record<string, string>) =>
    await (route.GET as Handler)(new NextRequest(`${BASE}${path}`, { headers }), {
      params: Promise.resolve(params),
    });
  const history = await get(historyRoute, '/api/imports/locations', { key: 'locations' });
  const body = (await history.json()) as { data: { id: string }[]; meta: { total: number } };
  const status = async (batch: typeof own) => [
    (await get(batchRoute, `/api/imports/batches/${batch.id}`, { id: batch.id })).status,
    (await get(fileRoute, `/api/files/${batch.errorFileId}`, { id: batch.errorFileId })).status,
  ];
  const session = await resolveSession(current.db, new Headers(headers));
  page.user = session.ok ? session.user : null;
  const Hub = (ImportsHubPage() as ReactElement<{ children: ReactElement }>).props.children
    .type as () => Promise<ReactElement>;
  renderToStaticMarkup(await Hub());
  return {
    history: body.data.map((row) => row.id).sort(),
    total: Number(body.meta.total),
    own: await status(own),
    other: await status(other),
    hub: [own, other].map((batch) => page.recent.includes(batch.id)),
  };
}

const everything = () => ({
  history: [own.id, other.id].sort(),
  total: 2,
  own: [200, 200],
  other: [200, 200],
  hub: [true, true],
});
const ownOnly = () => ({
  history: [own.id],
  total: 1,
  own: [200, 200],
  other: [404, 404],
  hub: [true, false],
});

describe.each(['local', 'core'] as const)('import history (%s roles)', (mode) => {
  async function signIn(scopes: Scopes): Promise<string> {
    const cookie = await signInCookieForUser(current.db, current.ids.admin);
    if (mode === 'core') {
      await current.pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
      await grantCoreAdmin(scopes);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    } else if (scopes.client !== 'all') {
      await current.db
        .update(userProfiles)
        .set({ allClients: false })
        .where(eq(userProfiles.userId, current.ids.admin));
    }
    return cookie;
  }

  it('shows every import to a person with every client, whatever client is selected', async () => {
    const cookie = await signIn({ warehouse: 'all', client: 'all' });
    expect(await reads(cookie)).toEqual(everything());
    expect(await reads(cookie, current.ids.c1)).toEqual(everything());
  }, 120_000);

  it('shows a person limited to some clients the imports they uploaded', async () => {
    const cookie = await signIn({ warehouse: 'all', client: [current.ids.c1] });
    expect(await reads(cookie)).toEqual(ownOnly());
    expect(await reads(cookie, current.ids.c1)).toEqual(ownOnly());
  }, 120_000);

  it.runIf(mode === 'core')(
    'does not narrow by warehouse',
    async () => {
      const cookie = await signIn({ warehouse: [current.ids.wh1], client: 'all' });
      expect(await reads(cookie)).toEqual(everything());
    },
    120_000,
  );
});

it('answers for a hidden import as for one that does not exist', async () => {
  const cookie = await signInCookieForUser(current.db, current.ids.admin);
  await current.db
    .update(userProfiles)
    .set({ allClients: false })
    .where(eq(userProfiles.userId, current.ids.admin));
  const answer = async (id: string) => {
    const request = new NextRequest(`${BASE}/api/imports/batches/${id}`, {
      headers: { host: 'localhost:3000', cookie },
    });
    const response = await (batchRoute.GET as unknown as Handler)(request, {
      params: Promise.resolve({ id }),
    });
    const { code, error } = (await response.json()) as { code: string; error: { message: string } };
    return { status: response.status, code, message: error.message };
  };
  const hidden = await answer(other.id);
  expect(hidden.status).toBe(404);
  expect(hidden).toEqual(await answer('no-such-import'));
}, 120_000);
