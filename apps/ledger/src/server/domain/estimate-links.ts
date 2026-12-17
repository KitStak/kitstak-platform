/**
 * The no login estimate link (`/e/[token]`), built like the invoice link (public-links.ts): the
 * table keeps only the SHA-256 of a token. A visitor has no workspace, so the lookup is one of the
 * `asSystem` callers the database guard allows, and it returns that one estimate and nothing else.
 * The customer can accept or decline while the estimate is sent and not past its good until date;
 * either is an activity row with actor kind `customer`.
 */
import 'server-only';
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgLedgerAccess } from '@/server/entitlements';
import { conflict, invalid } from '@/server/errors';
import { customerCanDecide, type EstimateStatus } from '@/lib/calc/estimate-status';
import { orgToday } from './invoices';
import { logActivity } from './activity';
import { readEstimateDocument, type EstimateDocument } from './estimate-document';
import { hashToken, LINK_DAYS } from './public-links';
import type { DomainContext } from './_shared';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;
const VIEW_EVERY_MS = 60 * 60 * 1000;

export const publicEstimatePath = (token: string): string => `/e/${token}`;

/** Makes a new link for one estimate inside `tx` and returns the token (shown once, never stored). */
export const issueEstimateLink = scoped(async function issueEstimateLink(
  tx: Transaction,
  ctx: DomainContext,
  estimateId: string,
): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await tx.execute(
    sql`insert into ledger.estimate_links (org_id, estimate_id, token_hash, token_prefix, expires_at)
        values (${ctx.orgId}::uuid, ${estimateId}::uuid, ${hashToken(token)}, ${token.slice(0, 6)}, now() + make_interval(days => ${LINK_DAYS}))`,
  );
  return token;
}, 1);

interface EstimateLinkHit {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly estimateId: string;
  readonly linkId: string;
  readonly lastViewedAt: Date | null;
}

async function findEstimateLink(token: string): Promise<EstimateLinkHit | null> {
  if (!TOKEN_RE.test(token)) return null;
  let linkWorkspace: string | undefined;
  if (/^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')) {
    const hit = await asSystem('Resolve restricted public link workspace', () =>
      db.execute<{ org_id: string | null }>(
        sql`select core.link_workspace('estimate', ${hashToken(token)}) as org_id`,
      ),
    );
    if (!hit.rows[0]?.org_id) return null;
    linkWorkspace = hit.rows[0].org_id;
  }
  const result = await asSystem(
    'public estimate page lookup (token hash)',
    () =>
      db.execute<{
        org_id: string;
        slug: string;
        estimate_id: string;
        link_id: string;
        last_viewed_at: Date | null;
      }>(
        sql`select l.org_id, o.slug, l.estimate_id, l.id as link_id, l.last_viewed_at
            from ledger.estimate_links l
            join ledger.estimates e on e.id = l.estimate_id and e.org_id = l.org_id
            join core.organization o on o.id = l.org_id
           where l.token_hash = ${hashToken(token)} and l.revoked_at is null and l.expires_at > now()
             and e.status <> 'draft' and e.deleted_at is null
           limit 1`,
      ),
    linkWorkspace,
  );
  const row = result.rows[0];
  if (row && (await orgLedgerAccess({ id: row.org_id })) === 'locked') return null;
  return row
    ? {
        orgId: row.org_id,
        orgSlug: row.slug,
        estimateId: row.estimate_id,
        linkId: row.link_id,
        lastViewedAt: row.last_viewed_at ? new Date(row.last_viewed_at) : null,
      }
    : null;
}

function customerContextOf(hit: EstimateLinkHit): DomainContext {
  return {
    orgId: hit.orgId,
    orgSlug: hit.orgSlug,
    userId: 'customer',
    userName: 'Customer',
    orgRole: 'guest',
    actorKind: 'customer',
  };
}

export interface PublicEstimate {
  readonly doc: EstimateDocument;
  readonly today: string;
  readonly canDecide: boolean;
}

/** Notes a view on the link and, at most once an hour per link, an `estimate.viewed` activity row. */
const noteEstimateView = scoped(async function noteEstimateView(
  ctx: DomainContext,
  hit: EstimateLinkHit,
  what: 'page' | 'pdf',
): Promise<void> {
  if (hit.lastViewedAt && Date.now() - hit.lastViewedAt.getTime() < VIEW_EVERY_MS) return;
  await db.transaction(async (tx) => {
    const updated = await tx.execute(
      sql`update ledger.estimate_links set last_viewed_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${hit.linkId}::uuid and (last_viewed_at is null or last_viewed_at < now() - interval '1 hour')`,
    );
    if ((updated.rowCount ?? 0) > 0)
      await logActivity(tx, ctx, {
        verb: 'estimate.viewed',
        entityType: 'estimate',
        entityId: hit.estimateId,
        meta: { via: what },
      });
  });
});

/** The estimate a link names, read as the customer, with the view noted. Null for a bad, expired or revoked link. */
export async function openPublicEstimate(
  token: string,
  what: 'page' | 'pdf',
): Promise<PublicEstimate | null> {
  const hit = await findEstimateLink(token);
  if (!hit) return null;
  const ctx = customerContextOf(hit);
  const [doc, today] = await Promise.all([readEstimateDocument(ctx, hit.estimateId), orgToday(ctx)]);
  await noteEstimateView(ctx, hit, what).catch((error: unknown) => {
    // A view that cannot be noted still shows the estimate.
    console.error('[ledger] estimate view not noted', {
      orgId: hit.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  return { doc, today, canDecide: customerCanDecide(doc.estimateStatus, doc.expiresOn, today) };
}

export interface CustomerDecision {
  readonly decision: 'accepted' | 'declined';
  readonly name: string;
  readonly note: string | null;
}

const recordCustomerDecision = scoped(async function recordCustomerDecision(
  ctx: DomainContext,
  estimateId: string,
  input: CustomerDecision,
  today: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const found = await tx.execute<{ status: EstimateStatus; expires_on: string | null }>(
      sql`select status, expires_on::text from ledger.estimates where org_id = ${ctx.orgId}::uuid and id = ${estimateId}::uuid and deleted_at is null for update`,
    );
    const row = found.rows[0];
    if (!row || !customerCanDecide(row.status, row.expires_on, today)) {
      throw conflict(
        row?.status === 'sent'
          ? 'This estimate is past its good until date. Ask the company that sent it for a new one.'
          : 'This estimate already has an answer.',
      );
    }
    await tx.execute(
      sql`update ledger.estimates set status = ${input.decision}, decided_at = now(), decided_name = ${input.name || null}, decided_note = ${input.note}, decided_by = null, updated_at = now(), version = version + 1
           where org_id = ${ctx.orgId}::uuid and id = ${estimateId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: `estimate.${input.decision}`,
      entityType: 'estimate',
      entityId: estimateId,
      after: { name: input.name || null, note: input.note, via: 'link' },
    });
  });
});

/** The customer accepts or turns down the estimate on its view page. */
export async function decidePublicEstimate(
  token: string,
  input: CustomerDecision,
): Promise<'accepted' | 'declined'> {
  const hit = await findEstimateLink(token);
  if (!hit)
    throw invalid(
      'This link does not open an estimate any more. Ask the company that sent it for a new one.',
    );
  const name = input.name.trim().slice(0, 200);
  if (input.decision === 'accepted' && name.length === 0)
    throw invalid('Type your name to accept.', { name: 'Type your name.' });
  const ctx = customerContextOf(hit);
  await recordCustomerDecision(
    ctx,
    hit.estimateId,
    { decision: input.decision, name, note: input.note?.trim().slice(0, 2000) || null },
    await orgToday(ctx),
  );
  return input.decision;
}
