/**
 * Platform API tokens in the CRM: authentication, the event log and the dry run. The pure rules and
 * the reasons are in `platform-token-model.ts`; `withApi` is the only caller.
 */
import 'server-only';
import { ApiTokenError, recordApiTokenEvent, resolveApiToken, scopeAllows, scopeRefusal, type ApiTokenLevel } from '@kitstak/db/api-tokens';
import { eq } from 'drizzle-orm';
import { mustChangePassword } from '@/server/auth/password-change';
import { db, type Database, type Executor } from '@/server/db';
import { user } from '@/server/db/schema';
import { ForbiddenError, UnauthenticatedError } from '@/server/http/errors';
import { logger } from '@/server/logger';
import { enforceRateLimit, rateLimitHeaders } from '@/server/rate-limit';
import { tokenSession, type TokenPrincipal } from './admin-token-auth';
import { collectIds, normalizeRoute, platformPermissions } from './platform-token-model';

/** Ids per event row, well under the 4,096 character target limit of `core.api_token_events`. */
const EVENT_IDS = 90;

export interface PlatformTokenRoute {
  readonly level: ApiTokenLevel;
  /** Records one call writes, for the per token rate limit. Default 1. */
  readonly records?: (body: unknown) => number;
  /** A reason this body is not allowed with a platform token, or null. */
  readonly refuse?: (body: unknown) => string | null;
}

/**
 * Resolves the token to a principal. Every well formed token costs a database read, so the caller's
 * IP is limited first. The scope is NOT checked here: `assertPlatformScope` does, once the principal
 * is known, so a refused request is logged against its token.
 */
export async function authenticatePlatformToken(headers: Headers, ip: string | null): Promise<TokenPrincipal> {
  enforceRateLimit('apiTokenAuth', `ip:${ip ?? 'unknown'}`);
  try {
    const token = await resolveApiToken(db, headers.get('authorization'));
    const [owner] = await db.select().from(user).where(eq(user.id, token.userId)).limit(1);
    if (!owner) throw new UnauthenticatedError('This API token is not valid, was revoked or has expired.');
    return {
      kind: 'platform',
      tokenId: token.tokenId,
      orgId: token.orgId,
      name: token.name,
      scopes: token.scopes,
      expiresAt: token.expiresAt,
      permissions: platformPermissions(token.scopes),
      session: tokenSession(owner, { tokenId: token.tokenId, orgId: token.orgId, expiresAt: new Date(token.expiresAt), headers }),
    };
  } catch (error: unknown) {
    if (error instanceof ApiTokenError && error.code === 'UNAUTHENTICATED') throw new UnauthenticatedError(error.message);
    throw error;
  }
}

/**
 * The token's app scope, and the owner's account state. A person who was given a new password by an
 * administrator may have had their account taken over, so their tokens stop until they choose one.
 */
export async function assertPlatformScope(token: TokenPrincipal, level: ApiTokenLevel): Promise<void> {
  if (!scopeAllows(token.scopes, 'crm', level)) throw new ForbiddenError(scopeRefusal('crm', level), { reason: 'token_scope' });
  if (await mustChangePassword(token.session.user.id)) {
    throw new ForbiddenError('The owner of this token must choose a new password first.', { reason: 'password_change_required' });
  }
}

/** Counts records against the token's own limit; throws when it is used up. */
export function chargePlatformWrite(token: TokenPrincipal, records = 1): Record<string, string> {
  return rateLimitHeaders(enforceRateLimit('apiTokenWrite', token.tokenId, records));
}

export interface PlatformWrite {
  readonly token: TokenPrincipal;
  readonly method: string;
  readonly url: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly dryRun: boolean;
}

/**
 * One line in the token's log per write that was accepted or refused (W6); a large bulk write gets
 * one line per `EVENT_IDS` ids.
 */
async function recordPlatformWrite(
  executor: Executor,
  input: PlatformWrite & { readonly data?: unknown; readonly errorCode?: string },
): Promise<void> {
  const { path, ids } = collectIds(input.params, input.data);
  const ok = input.errorCode === undefined;
  // The ids of records a dry run made do not exist after it, so they are only counted.
  const kept = input.dryRun ? [] : ids;
  const parts = Math.max(1, Math.ceil(kept.length / EVENT_IDS));
  for (let part = 0; part < parts; part += 1) {
    await recordApiTokenEvent(executor, {
      tokenId: input.token.tokenId,
      orgId: input.token.orgId,
      app: 'crm',
      action: normalizeRoute(input.method, input.url, input.params),
      ok,
      dryRun: input.dryRun,
      errorCode: input.errorCode ?? null,
      target: {
        ...path,
        ...(ok && { count: ids.length, ids: kept.slice(part * EVENT_IDS, (part + 1) * EVENT_IDS) }),
        ...(parts > 1 && { part: part + 1, parts }),
      },
    });
  }
}

/** Logs a refusal or a dry run, which changed nothing. Best effort: it never fails the answer. */
export async function logPlatformWrite(
  input: PlatformWrite & { readonly data?: unknown; readonly errorCode?: string },
): Promise<void> {
  try {
    await recordPlatformWrite(db, input);
  } catch (error: unknown) {
    logger.error('platform_token.event_failed', { tokenId: input.token.tokenId, orgId: input.token.orgId, error });
  }
}

/** Carries a dry run's result out of the transaction that is rolled back. */
class DryRunRollback extends Error {
  constructor(readonly output: unknown) {
    super('dry run');
    this.name = 'DryRunRollback';
  }
}

/**
 * Runs the handler in one transaction. A real write commits together with its log line, so neither
 * exists without the other. A dry run is always rolled back, then logged: service writes, activity,
 * notifications, realtime NOTIFY and the webhook outbox all use `ctx.db`, so none of them survive.
 */
export async function runPlatformWrite<R extends { readonly data: unknown }>(
  write: PlatformWrite,
  run: (tx: Database) => Promise<R>,
): Promise<R> {
  try {
    const result = await db.transaction(async (tx) => {
      const output = await run(tx as unknown as Database);
      if (write.dryRun) throw new DryRunRollback(output);
      await recordPlatformWrite(tx, { ...write, data: output.data });
      return output;
    });
    return result;
  } catch (error: unknown) {
    if (!(error instanceof DryRunRollback)) throw error;
    const output = error.output as R;
    await logPlatformWrite({ ...write, data: output.data });
    return output;
  }
}
