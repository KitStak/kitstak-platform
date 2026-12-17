'use server';
/**
 * Sign in, sign up and "invite a teammate" as server actions (docs/billing/SPEC.md section 13: no
 * console errors on a normal path).
 *
 * A wrong password, an email that already has an account, a bad invite address and "all seats are
 * in use" are expected answers, not failures. When the browser calls the auth endpoints itself, each
 * of them comes back as 401, 422, 400 or 403 and the browser prints "Failed to load resource" in
 * the console. Here the browser calls a server action, which always answers 200 with a plain
 * result, so the console stays clean and the form shows the sentence.
 *
 * Nothing about the rules changes. Each action hands a real request to the SAME Better Auth
 * handler the `/api/auth/*` route uses, with the caller's own cookies, origin and address. The
 * rate limits, the password policy, the lockout, the seat check and every other hook run exactly
 * as they do for a direct call, and the session cookie is set by the same code. Only these three
 * endpoints can be reached through this file. Resend invite (F-46) is the invite endpoint again.
 */
import { randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { DEFAULT_PASSWORD_POLICY, validatePassword } from '@kitstak/auth/password-policy';
import { and, eq } from 'drizzle-orm';
import { inviteEmailStatus } from '@kitstak/billing/server';
import { bindOrg, runRequest } from '@kitstak/db/request-pool';
import { account, invitation } from '@kitstak/db/schema';
import { auth } from '@/server/auth';
import { db } from '@/server/db';
import { env } from '@/server/env';
import { resendInviteBody, retireResentInvite } from '@/server/invite-resend';
import { isActiveOrgMember } from '@/server/orgs';
import { getSession } from '@/server/session';

export interface AuthRelayResult {
  readonly ok: boolean;
  /** The auth endpoint's own answer, kept for the form's error words. null on success. */
  readonly error: { readonly code?: string; readonly message?: string; readonly status: number } | null;
  /**
   * Invites only: 'sent' when the mail provider took the invite email, 'queued' when it waits for
   * the one minute job (the provider was down). A form says "sent" only for 'sent' (review round 4).
   */
  readonly delivery?: 'sent' | 'queued';
}

/** The request headers the auth layer reads: who is calling, from where, and with which session. */
const FORWARDED_HEADERS = [
  'cookie',
  'origin',
  'referer',
  'user-agent',
  'accept-language',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'x-vercel-forwarded-for',
  'x-vercel-ip-country',
  'cf-connecting-ip',
] as const;

/**
 * Hands the auth handler's cookies (the session, the cached session data) to the browser. The
 * handler answered a request this action made on the server, so its `Set-Cookie` lines have to be
 * copied onto the action's own response. Every attribute is kept as the auth layer set it.
 */
async function forwardCookies(response: Response): Promise<void> {
  const lines = response.headers.getSetCookie();
  if (lines.length === 0) return;
  const jar = await cookies();
  for (const line of lines) {
    const [pair, ...attributes] = line.split(';');
    const cut = (pair ?? '').indexOf('=');
    if (cut <= 0) continue;
    const name = (pair ?? '').slice(0, cut).trim();
    const raw = (pair ?? '').slice(cut + 1).trim();
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
      // Not encoded. Keep it as it is.
    }
    const options: {
      path?: string;
      domain?: string;
      maxAge?: number;
      expires?: Date;
      httpOnly?: boolean;
      secure?: boolean;
      sameSite?: 'lax' | 'strict' | 'none';
      partitioned?: boolean;
    } = {};
    for (const attribute of attributes) {
      const at = attribute.indexOf('=');
      const key = (at === -1 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
      const val = at === -1 ? '' : attribute.slice(at + 1).trim();
      if (key === 'path') options.path = val;
      else if (key === 'domain') options.domain = val;
      else if (key === 'max-age' && /^-?\d+$/.test(val)) options.maxAge = Number(val);
      else if (key === 'expires' && !Number.isNaN(Date.parse(val))) options.expires = new Date(val);
      else if (key === 'httponly') options.httpOnly = true;
      else if (key === 'secure') options.secure = true;
      else if (key === 'partitioned') options.partitioned = true;
      else if (key === 'samesite') {
        const mode = val.toLowerCase();
        if (mode === 'lax' || mode === 'strict' || mode === 'none') options.sameSite = mode;
      }
    }
    jar.set(name, value, options);
  }
}

type RelayPath = '/sign-in/email' | '/sign-up/email' | '/organization/invite-member';

async function relay(
  path: RelayPath,
  body: Record<string, unknown>,
  /** Called with the endpoint's own answer when it worked, before the result goes back. */
  onSuccess?: (payload: unknown) => Promise<void>,
): Promise<AuthRelayResult> {
  const incoming = await headers();
  const forwarded = new Headers({ 'content-type': 'application/json' });
  for (const name of FORWARDED_HEADERS) {
    const value = incoming.get(name);
    if (value) forwarded.set(name, value);
  }
  let response: Response;
  try {
    const url = new URL(`/api/auth${path}`, env.BETTER_AUTH_URL);
    response = await auth.handler(
      new Request(url, { method: 'POST', headers: forwarded, body: JSON.stringify(body) }),
    );
  } catch (error: unknown) {
    console.error(`[portal] auth relay failed (${path})`, error instanceof Error ? error.message : error);
    return { ok: false, error: { status: 500 } };
  }
  await forwardCookies(response);
  if (response.ok) {
    if (onSuccess) {
      try {
        await onSuccess(await response.clone().json());
      } catch (error: unknown) {
        console.error(
          `[portal] auth relay follow up failed (${path})`,
          error instanceof Error ? error.message : error,
        );
      }
    }
    return { ok: true, error: null };
  }
  let payload: { code?: unknown; message?: unknown } = {};
  try {
    payload = (await response.json()) as { code?: unknown; message?: unknown };
  } catch {
    // An answer with no body still has its status.
  }
  return {
    ok: false,
    error: {
      status: response.status,
      ...(typeof payload.code === 'string' ? { code: payload.code } : {}),
      ...(typeof payload.message === 'string' ? { message: payload.message } : {}),
    },
  };
}

const BAD_INPUT: AuthRelayResult = {
  ok: false,
  error: { status: 400, code: 'INVALID_INPUT', message: 'Check what you entered and try again.' },
};

const signInSchema = z.object({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(200),
  rememberMe: z.boolean().optional(),
});

export async function signInAction(input: unknown): Promise<AuthRelayResult> {
  const parsed = signInSchema.safeParse(input);
  if (!parsed.success) return BAD_INPUT;
  return relay('/sign-in/email', parsed.data);
}

const signUpSchema = z.object({
  name: z.string().min(1).max(200),
  email: z.string().min(1).max(320),
  /** Left out for "Email me a code instead": the account then has no password a person knows. */
  password: z.string().min(1).max(200).optional(),
  noPassword: z.boolean().optional(),
  timezone: z.string().max(100).optional(),
});

/**
 * A password for an account whose owner chose "Email me a code instead" (review round 3). It is
 * long, random and never shown, stored or sent anywhere but through the normal sign up, which keeps
 * only its hash, and that hash is removed again right after the account is made (see `signUpAction`).
 * The person signs in with an emailed code, and can set a password of their own at any time on
 * their account page or with "Forgot password?".
 */
function unknowablePassword(email: string): string {
  // A random string can, very rarely, hold the email name by chance. Draw again until the shared
  // password rules accept it, so this sign up is never refused for a password nobody chose.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `Kc-${randomBytes(33).toString('base64url')}`;
    if (validatePassword(candidate, DEFAULT_PASSWORD_POLICY, { email }).length === 0) return candidate;
  }
  return `Kc-${randomBytes(33).toString('base64url')}`;
}

export async function signUpAction(input: unknown): Promise<AuthRelayResult> {
  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) return BAD_INPUT;
  const { noPassword, password, ...rest } = parsed.data;
  if (noPassword === true) {
    return relay('/sign-up/email', { ...rest, password: unknowablePassword(rest.email) }, async (payload) => {
      // "No password needed" is now simply true (review round 4): the account that was just made
      // keeps no password row at all. Before, it kept the hash of a random password nobody knew,
      // and the account looked like one whose owner had chosen a password. Only the account this
      // very sign up created is touched: the id comes from the sign up's own answer.
      const created = (payload as { user?: { id?: unknown; email?: unknown } } | null)?.user;
      if (typeof created?.id !== 'string' || typeof created.email !== 'string') return;
      if (created.email.trim().toLowerCase() !== rest.email.trim().toLowerCase()) return;
      await db
        .delete(account)
        .where(and(eq(account.userId, created.id), eq(account.providerId, 'credential')));
    });
  }
  if (!password) return BAD_INPUT;
  return relay('/sign-up/email', { ...rest, password });
}

// Limit follow-up queries to a verified membership or a successful invitation.
// The HTTP handler must perform its own session and permission checks first.
function inInviteOrg<T>(orgId: string, work: () => Promise<T>) {
  return runRequest(() => {
    bindOrg(orgId);
    return work();
  })();
}

const inviteSchema = z.object({
  email: z.string().min(1).max(320),
  // Guest and warehouse only are free: they use no seat (`CATALOG.freeRoles` in @kitstak/billing).
  role: z.enum(['admin', 'member', 'viewer', 'guest', 'warehouse']),
  organizationId: z.string().min(1).max(100),
});

export async function inviteMemberAction(input: unknown): Promise<AuthRelayResult> {
  const parsed = inviteSchema.safeParse(input);
  if (!parsed.success) return BAD_INPUT;
  let delivery: 'sent' | 'queued' = 'queued';
  const result = await relay('/organization/invite-member', parsed.data, async (payload) => {
    const id = (payload as { id?: unknown } | null)?.id;
    if (
      typeof id === 'string' &&
      (await inInviteOrg(parsed.data.organizationId, async () => inviteEmailStatus(db, id))) === 'sent'
    )
      delivery = 'sent';
  });
  return result.ok ? { ...result, delivery } : result;
}

const resendSchema = z.object({
  invitationId: z.string().min(1).max(100),
  organizationId: z.string().min(1).max(100),
});

const INVITE_GONE: AuthRelayResult = {
  ok: false,
  error: {
    status: 404,
    code: 'INVITATION_NOT_FOUND',
    message: 'That invite is no longer open. Reload the page.',
  },
};

/**
 * Resend a pending invite from Organization settings (F-46), as the CRM and the WMS do: the same
 * address, role and team get a new invite with a fresh 7 day expiry and a new email, and the old
 * invite is canceled. It is the invite endpoint again, with the caller's own session, so it needs
 * the same rights as sending the invite (`invite-resend.ts`).
 */
export async function resendInvitationAction(input: unknown): Promise<AuthRelayResult> {
  const parsed = resendSchema.safeParse(input);
  if (!parsed.success) return BAD_INPUT;
  const { invitationId, organizationId } = parsed.data;
  const session = await getSession();
  if (!session)
    return {
      ok: false,
      error: { status: 401, code: 'UNAUTHORIZED', message: 'Sign in again to resend this invite.' },
    };
  // The same answer for "no such invite" and "not your organization", so ids cannot be probed.
  if (!(await isActiveOrgMember(session.user.id, organizationId))) return INVITE_GONE;
  const [open] = await inInviteOrg(organizationId, async () =>
    db
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        teamId: invitation.teamId,
        organizationId: invitation.organizationId,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, invitationId),
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, 'pending'),
        ),
      )
      .limit(1),
  );
  if (!open) return INVITE_GONE;
  let delivery: 'sent' | 'queued' = 'queued';
  const result = await relay('/organization/invite-member', resendInviteBody(open), async (payload) => {
    const id = (payload as { id?: unknown } | null)?.id;
    const freshId = typeof id === 'string' ? id : null;
    await inInviteOrg(organizationId, async () => {
      await retireResentInvite(db, { previousId: open.id, organizationId, freshId });
      if (freshId && (await inviteEmailStatus(db, freshId)) === 'sent') delivery = 'sent';
    });
  });
  return result.ok ? { ...result, delivery } : result;
}
