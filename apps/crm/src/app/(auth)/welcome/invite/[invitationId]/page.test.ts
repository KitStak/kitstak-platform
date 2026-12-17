import { afterEach, expect, it, vi } from 'vitest';
import InviteAcceptPage from './page';

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('@/server/auth/session', () => ({ getSession: session }));
vi.mock('@/server/env', () => ({ env: { DATABASE_URL: 'postgres://kitstak_crm@localhost/test' } }));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/features/wizards/invite-accept', () => ({ InviteAccept: () => null }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
const invitationId = 'b592a870-4069-4fe4-b014-cce2157721bb';
const params = Promise.resolve({ invitationId });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('hands an unscoped invitation to Portal before any session or local invitation lookup', async () => {
  vi.stubEnv('VERCEL_ENV', 'development');
  vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://portal.example/');
  await expect(InviteAcceptPage({ params })).rejects.toThrow('https://portal.example/invite/' + invitationId);
  expect(session).not.toHaveBeenCalled();
});

it('keeps Preview invitations on the same branch even when a live Portal URL is configured', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('VERCEL_BRANCH_URL', 'crm-git-new-team-kitstakllc.vercel.app');
  vi.stubEnv('NEXT_PUBLIC_PORTAL_URL', 'https://portal.example');
  await expect(InviteAcceptPage({ params })).rejects.toThrow(
    'https://portal-git-new-team-kitstakllc.vercel.app/invite/' + invitationId,
  );
  expect(session).not.toHaveBeenCalled();
});
