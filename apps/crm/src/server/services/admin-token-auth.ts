/**
 * Bearer authentication for personal API tokens (`Authorization: Bearer ks_live_…`).
 *
 * Looks the SHA-256 hash up in `api_tokens` (not revoked, not expired, owner not switched off:
 * no row in `core.sign_in_blocks`, the same rule as platform tokens in @kitstak/db api-tokens.ts),
 * loads the owner, and returns a session-shaped principal plus the token's org and scopes.
 * `withApi` then requires the request's org to be the token's org and the route permission to be
 * covered by both the owner's role and the token's scopes. `last_used_at` is written at most once
 * a minute.
 */
import 'server-only';
import { isSignInBlocked } from '@kitstak/auth/sign-in-block';
import { restrictedLogin, runForOrg } from '@kitstak/db/request-pool';
import { env } from '@/server/env';
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import type { Session } from '@/server/auth/session';
import { db } from '@/server/db';
import { apiTokens, user } from '@/server/db/schema';
import { UnauthenticatedError } from '@/server/http/errors';
import { logger } from '@/server/logger';
import { hashToken } from './admin-security';
import type { Permission } from '@/server/rbac';
import {
  parseBearerToken,
  permissionsForScopes,
  shouldTouchLastUsed,
  TOKEN_LAST_USED_THROTTLE_MS,
} from './admin-token-scopes';

export interface TokenPrincipal {
  /** `crm`: CRM's own `ks_live_` token. `platform`: `ks_pat_` (`platform-token.ts`). */
  readonly kind: 'crm' | 'platform';
  readonly session: Session;
  readonly tokenId: string;
  readonly orgId: string;
  readonly scopes: readonly string[];
  /** What the scopes cover. The effective grant is this and the owner's role, together. */
  readonly permissions: ReadonlySet<Permission>;
  /** Platform tokens only. */
  readonly name?: string;
  readonly expiresAt?: string;
}

/** A session shaped principal for a token request. */
export function tokenSession(
  owner: typeof user.$inferSelect,
  token: {
    readonly tokenId: string;
    readonly orgId: string;
    readonly expiresAt: Date;
    readonly createdAt?: Date;
    readonly headers: Headers;
  },
): Session {
  const now = new Date();
  return {
    user: owner,
    session: {
      id: `api_token:${token.tokenId}`,
      token: '',
      userId: owner.id,
      createdAt: token.createdAt ?? now,
      updatedAt: now,
      expiresAt: token.expiresAt,
      ipAddress: null,
      userAgent: token.headers.get('user-agent'),
      activeOrganizationId: token.orgId,
      activeTeamId: null,
    },
  } as unknown as Session;
}

/** True when the request carries an `Authorization: Bearer` header (valid or not). */
export function hasBearerHeader(headers: Headers): boolean {
  return /^Bearer\s/i.test(headers.get('authorization')?.trim() ?? '');
}

/**
 * Resolve a bearer token. Returns null when no bearer header is present; throws
 * UnauthenticatedError for malformed, unknown, revoked or expired tokens.
 */
export async function authenticateApiToken(headers: Headers): Promise<TokenPrincipal | null> {
  if (!hasBearerHeader(headers)) return null;
  const raw = parseBearerToken(headers.get('authorization'));
  if (!raw) throw new UnauthenticatedError('Invalid API token');
  const digest = hashToken(raw);
  if (restrictedLogin(env.DATABASE_URL)) {
    // No browser session or workspace yet. Discover only the matching workspace,
    // then re-check the token and record the audit under its normal row policy.
    const result = await db.execute<{ org_id: string | null }>(
      sql`SELECT core.crm_token_org(${digest}) AS org_id`,
    );
    const orgId = result.rows[0]?.org_id;
    if (!orgId) throw new UnauthenticatedError('Invalid, revoked or expired API token');
    const row = await runForOrg(orgId, () => findLiveToken(digest));
    // The workspace role cannot read `core.sign_in_blocks`. The sign in role this request still
    // runs as (no organization bound yet) can, so the block is checked here, before any use:
    // a switched off owner's token is refused and is not marked as used.
    if (await isSignInBlocked(db, row.token.userId))
      throw new UnauthenticatedError('Invalid, revoked or expired API token');
    await runForOrg(orgId, () => touchLastUsed(row.token));
    return principalFor(headers, row);
  }
  const row = await findLiveToken(digest);
  // A switched off owner has no working token. Checked before the token is marked as used.
  if (await isSignInBlocked(db, row.token.userId))
    throw new UnauthenticatedError('Invalid, revoked or expired API token');
  await touchLastUsed(row.token);
  return principalFor(headers, row);
}

type LiveToken = { readonly token: typeof apiTokens.$inferSelect; readonly owner: typeof user.$inferSelect };

/** The token row and its owner, or a refusal: unknown, revoked and expired tokens all look alike. */
async function findLiveToken(digest: string): Promise<LiveToken> {
  const now = new Date();
  const [row] = await db
    .select({ token: apiTokens, owner: user })
    .from(apiTokens)
    .innerJoin(user, eq(user.id, apiTokens.userId))
    .where(
      and(
        eq(apiTokens.tokenHash, digest),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
      ),
    )
    .limit(1);
  if (!row) throw new UnauthenticatedError('Invalid, revoked or expired API token');
  return row;
}

/** Marks the token as used, at most once a minute. Only after every refusal has had its turn. */
async function touchLastUsed(token: LiveToken['token']): Promise<void> {
  const now = new Date();
  // Core records authentication in the winning last-used update, once per token per minute.
  if (shouldTouchLastUsed(token.lastUsedAt, now.getTime())) {
    const cutoff = new Date(now.getTime() - TOKEN_LAST_USED_THROTTLE_MS);
    // AWAITED (best effort): the fire-and-forget UPDATE could still be in flight when the
    // response ended; a serverless suspend then freezes it mid-query and wedges the pooled
    // connection. The touch is throttled to at most once a minute per token, so the extra
    // round-trip is negligible.
    try {
      await db
        .update(apiTokens)
        .set({ lastUsedAt: now })
        .where(
          and(eq(apiTokens.id, token.id), or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, cutoff))),
        );
    } catch (error: unknown) {
      logger.warn('api_token.touch_failed', { tokenId: token.id, error });
    }
  }
}

function principalFor(headers: Headers, row: LiveToken): TokenPrincipal {
  const now = new Date();
  const session = tokenSession(row.owner, {
    tokenId: row.token.id,
    orgId: row.token.orgId,
    createdAt: row.token.createdAt,
    expiresAt: row.token.expiresAt ?? new Date(now.getTime() + 3_600_000),
    headers,
  });

  return {
    kind: 'crm',
    session,
    tokenId: row.token.id,
    orgId: row.token.orgId,
    scopes: row.token.scopes,
    permissions: permissionsForScopes(row.token.scopes),
  };
}
