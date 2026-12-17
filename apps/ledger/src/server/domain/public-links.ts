/**
 * The public invoice link (docs/ledger/SPEC.md 4.5.8). `ledger.public_links` holds only the
 * SHA-256 of a token and its first characters, never the token. A link lives 365 days after the
 * last send; a resend renews every live link of the invoice. A visitor has no workspace, so the
 * lookup is one of the `asSystem` callers the database guard allows; it returns that one invoice
 * and nothing else. Every view is an activity row (actor kind `customer`), at most one an hour.
 */
import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db, type Transaction } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import { orgLedgerAccess } from '@/server/entitlements';
import { logActivity } from './activity';
import { readInvoiceDocument, type InvoiceDocument } from './invoice-document';
import type { DomainContext } from './_shared';

export const LINK_DAYS = 365;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The path of the public page for a token. */
export const publicInvoicePath = (token: string): string => `/i/${token}`;

/** Makes a new link for one invoice inside `tx` and returns the token (shown once, never stored). */
export const issuePublicLink = scoped(async function issuePublicLink(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await tx.execute(
    sql`insert into ledger.public_links (org_id, invoice_id, token_hash, token_prefix, expires_at)
        values (${ctx.orgId}::uuid, ${invoiceId}::uuid, ${hashToken(token)}, ${token.slice(0, 6)}, now() + make_interval(days => ${LINK_DAYS}))`,
  );
  return token;
}, 1);

/** A resend renews it: every live link of the invoice runs 365 days from now. */
export const renewPublicLinks = scoped(async function renewPublicLinks(
  tx: Transaction,
  ctx: DomainContext,
  invoiceId: string,
): Promise<void> {
  await tx.execute(
    sql`update ledger.public_links set expires_at = now() + make_interval(days => ${LINK_DAYS}), updated_at = now()
         where org_id = ${ctx.orgId}::uuid and invoice_id = ${invoiceId}::uuid and revoked_at is null`,
  );
}, 1);

export interface PublicLinkHit {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly invoiceId: string;
  readonly linkId: string;
  readonly lastViewedAt: Date | null;
}

/** The invoice behind a live, unexpired link, or null. Never throws on a bad token. */
export async function findPublicInvoice(token: string): Promise<PublicLinkHit | null> {
  if (!TOKEN_RE.test(token)) return null;
  let linkWorkspace: string | undefined;
  if (/^postgres(?:ql)?:\/\/kitstak_/.test(process.env.DATABASE_URL ?? '')) {
    const hit = await asSystem('Resolve restricted public link workspace', () =>
      db.execute<{ org_id: string | null }>(
        sql`select core.link_workspace('invoice', ${hashToken(token)}) as org_id`,
      ),
    );
    if (!hit.rows[0]?.org_id) return null;
    linkWorkspace = hit.rows[0].org_id;
  }
  const result = await asSystem(
    'public invoice page lookup (token hash)',
    () =>
      db.execute<{
        org_id: string;
        slug: string;
        invoice_id: string;
        link_id: string;
        last_viewed_at: Date | null;
      }>(
        sql`select l.org_id, o.slug, l.invoice_id, l.id as link_id, l.last_viewed_at
            from ledger.public_links l
            join ledger.invoices i on i.id = l.invoice_id and i.org_id = l.org_id
            join core.organization o on o.id = l.org_id
           where l.token_hash = ${hashToken(token)} and l.revoked_at is null and l.expires_at > now()
             and i.status <> 'draft' and i.deleted_at is null
           limit 1`,
      ),
    linkWorkspace,
  );
  const row = result.rows[0];
  // A workspace without Ledger in its plan has no Ledger (3.1): its links stop, and work again when
  // it has. View only keeps them: a customer can still read and download an invoice already sent.
  if (row && (await orgLedgerAccess({ id: row.org_id })) === 'locked') return null;
  return row
    ? {
        orgId: row.org_id,
        orgSlug: row.slug,
        invoiceId: row.invoice_id,
        linkId: row.link_id,
        lastViewedAt: row.last_viewed_at ? new Date(row.last_viewed_at) : null,
      }
    : null;
}

/** The context a public page acts in: the link's workspace, as the customer. */
export function customerContext(hit: PublicLinkHit): DomainContext {
  return {
    orgId: hit.orgId,
    orgSlug: hit.orgSlug,
    userId: 'customer',
    userName: 'Customer',
    orgRole: 'guest',
    actorKind: 'customer',
  };
}

const VIEW_EVERY_MS = 60 * 60 * 1000;

/** Notes a view on the link and, at most once an hour per link, an `invoice.viewed` activity row. */
export const recordPublicView = scoped(async function recordPublicView(
  ctx: DomainContext,
  hit: PublicLinkHit,
  what: 'page' | 'pdf',
): Promise<void> {
  if (hit.lastViewedAt && Date.now() - hit.lastViewedAt.getTime() < VIEW_EVERY_MS) return;
  await db.transaction(async (tx) => {
    const updated = await tx.execute(
      sql`update ledger.public_links set last_viewed_at = now()
           where org_id = ${ctx.orgId}::uuid and id = ${hit.linkId}::uuid and (last_viewed_at is null or last_viewed_at < now() - interval '1 hour')`,
    );
    if ((updated.rowCount ?? 0) === 0) return;
    await logActivity(tx, ctx, {
      verb: 'invoice.viewed',
      entityType: 'invoice',
      entityId: hit.invoiceId,
      meta: { via: what },
    });
  });
});

/** What the customer may see of an invoice: no internal note, no accounts, no entries. */
export interface PublicDocument {
  readonly doc: InvoiceDocument;
  readonly view: {
    readonly kind: InvoiceDocument['kind'];
    readonly number: string | null;
    readonly status: InvoiceDocument['status'];
    readonly issueDate: string;
    readonly dueDate: string | null;
    readonly termsName: string | null;
    readonly poNumber: string | null;
    readonly memo: string | null;
    readonly currency: string;
    readonly subtotalCents: string;
    readonly taxCents: string;
    readonly totalCents: string;
    readonly paidCents: string;
    readonly balanceCents: string;
    readonly shopName: string;
    readonly remitText: string | null;
    readonly customerName: string;
    readonly lines: readonly {
      readonly description: string;
      readonly quantity: string | null;
      readonly unitPrice: string | null;
      readonly amountCents: string;
      readonly taxCents: string;
      readonly rateMillionths: number | null;
      readonly inDispute: boolean;
    }[];
    readonly taxByRate: InvoiceDocument['taxByRate'];
    readonly discount: InvoiceDocument['discount'];
  };
}

/**
 * The public page and its PDF: looks the token up, reads that one invoice in its workspace as the
 * customer, and notes the view. Null when the link is bad, expired or revoked.
 */
export async function openPublicInvoice(token: string, what: 'page' | 'pdf'): Promise<PublicDocument | null> {
  const hit = await findPublicInvoice(token);
  if (!hit) return null;
  const ctx = customerContext(hit);
  const doc = await readInvoiceDocument(ctx, hit.invoiceId);
  await recordPublicView(ctx, hit, what).catch((error: unknown) => {
    // A view that cannot be noted still shows the invoice.
    console.error('[ledger] public view not noted', {
      orgId: hit.orgId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  const paid = BigInt(doc.appliedCents) + BigInt(doc.creditedCents) + BigInt(doc.writtenOffCents);
  return {
    doc,
    view: {
      kind: doc.kind,
      number: doc.number,
      status: doc.status,
      issueDate: doc.issueDate,
      dueDate: doc.dueDate,
      termsName: doc.termsName,
      poNumber: doc.poNumber,
      memo: doc.memo,
      currency: doc.currency,
      subtotalCents: doc.subtotalCents,
      taxCents: doc.taxCents,
      totalCents: doc.totalCents,
      paidCents: paid.toString(),
      balanceCents: doc.status === 'void' ? '0' : doc.balanceCents,
      shopName: doc.shop.name,
      remitText: doc.shop.remitText,
      customerName: doc.customer.name,
      lines: doc.lines.map((line) => ({
        description: line.description,
        quantity: line.showQuantity ? line.quantity : null,
        unitPrice: line.showQuantity ? line.unitPrice : null,
        amountCents: line.amountCents,
        taxCents: line.taxCents,
        rateMillionths: line.rateMillionths,
        inDispute: line.inDispute,
      })),
      taxByRate: doc.taxByRate,
      discount: doc.discount,
    },
  };
}
