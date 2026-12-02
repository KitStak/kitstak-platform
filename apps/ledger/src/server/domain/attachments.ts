/**
 * Files on bills and expenses (docs/ledger/SPEC.md 5.7 `ledger.attachments`): the photo or PDF of a
 * paper bill, the receipt of an expense. Images and PDF only, at most 10 MB. The bytes are kept in
 * the database (`storage = 'db'`), which works on every host. Downloads always go through
 * `GET /api/v1/attachments/[id]`, so access is checked on every read: bills need `ap:read`, or the
 * bill must be in the reader's own approval queue; an expense's receipts are read by whoever may see
 * that expense (`ap:read`, its approver, or the person it belongs to), so a submitter reads only
 * their own receipts.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { ledgerAccessFor, requireRight } from './access';
import { logActivity } from './activity';
import type { ExpenseStatus } from '@/lib/ledger-enums';
import { canSeeExpense, expenseReach } from './expense-core';
import { actorUserId, isUuid, type DomainContext } from './_shared';

export const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'application/pdf'] as const;
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface AttachmentRow {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedBy: string | null;
  readonly uploadedByName: string | null;
  readonly createdAt: string;
  /** Where the browser opens it (access checked there). */
  readonly url: string;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const GIF_MAGIC = [0x47, 0x49, 0x46];

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  return magic.every((value, index) => bytes[index] === value);
}

/** The type the bytes really are, so a renamed file can never be served as something else. */
export function sniffType(bytes: Uint8Array, claimed: string): AttachmentType | null {
  if (startsWith(bytes, PDF_MAGIC)) return 'application/pdf';
  if (startsWith(bytes, PNG_MAGIC)) return 'image/png';
  if (startsWith(bytes, JPEG_MAGIC)) return 'image/jpeg';
  if (startsWith(bytes, GIF_MAGIC)) return 'image/gif';
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp' && claimed === 'image/heic') return 'image/heic';
  return null;
}

const safeName = (name: string): string => (name.replace(/[\\/\0\r\n"]/g, '_').trim() || 'file').slice(0, 200);
const urlOf = (id: string) => `/api/v1/attachments/${id}`;

/** May this reader see a bill's files? `ap:read`, or the bill is in their own approval queue. */
async function canReadBill(ctx: DomainContext, billId: string | null): Promise<boolean> {
  const access = await ledgerAccessFor(ctx);
  if (access.rights.includes('ap:read')) return true;
  if (!billId || !access.rights.includes('ap:queue')) return false;
  const found = await db.execute(sql`select 1 from ledger.bills where org_id = ${ctx.orgId}::uuid and id = ${billId}::uuid and approver_id = ${ctx.userId}::uuid`);
  return found.rows.length > 0;
}

/**
 * Stores one file for a bill. `billId` null: the bill is being entered and does not exist yet; the
 * file waits, unlinked and only the uploader's, until the bill is saved.
 */
export const uploadBillFile = scoped(async function uploadBillFile(ctx: DomainContext, input: { readonly billId: string | null; readonly name: string; readonly contentType: string; readonly bytes: Uint8Array }): Promise<AttachmentRow> {
  await requireRight(ctx, 'bill:enter');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw invalid('Files can be up to 10 MB. Take a smaller photo, or save the PDF smaller.');
  const type = sniffType(input.bytes, input.contentType);
  if (!type) throw invalid('Ledger keeps photos (JPG, PNG, WEBP, HEIC, GIF) and PDF files. This file is something else.');
  if (input.billId !== null) {
    if (!isUuid(input.billId)) throw notFound('That bill');
    const bill = await db.execute<{ status: string }>(sql`select status from ledger.bills where org_id = ${ctx.orgId}::uuid and id = ${input.billId}::uuid and deleted_at is null`);
    if (!bill.rows[0]) throw notFound('That bill');
  }
  const name = safeName(input.name);
  return db.transaction(async (tx) => {
    const result = await tx.execute<{ id: string; created_at: string }>(
      sql`insert into ledger.attachments (org_id, entity_type, entity_id, name, content_type, size_bytes, storage, data, uploaded_by)
          values (${ctx.orgId}::uuid, 'bill', ${input.billId}::uuid, ${name}, ${type}, ${input.bytes.byteLength}, 'db', ${Buffer.from(input.bytes)}, ${actorUserId(ctx)}::uuid)
          returning id, created_at::text`,
    );
    const row = result.rows[0]!;
    await logActivity(tx, ctx, { verb: 'attachment.added', entityType: 'bill', entityId: input.billId, after: { attachmentId: row.id, name, sizeBytes: input.bytes.byteLength } });
    return { id: row.id, name, contentType: type, sizeBytes: input.bytes.byteLength, uploadedBy: actorUserId(ctx), uploadedByName: ctx.userName, createdAt: row.created_at, url: urlOf(row.id) };
  });
});

/** The files of one bill, newest first (reader checked by the caller's bill read). */
export const listBillFiles = scoped(async function listBillFiles(ctx: DomainContext, billId: string): Promise<readonly AttachmentRow[]> {
  if (!isUuid(billId) || !(await canReadBill(ctx, billId))) return [];
  const result = await db.execute<{ id: string; name: string; content_type: string; size_bytes: number; uploaded_by: string | null; who: string | null; created_at: string }>(
    sql`select a.id, a.name, a.content_type, a.size_bytes, a.uploaded_by, u.name as who, a.created_at::text from ledger.attachments a
          left join core."user" u on u.id = a.uploaded_by
         where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'bill' and a.entity_id = ${billId}::uuid order by a.created_at desc`,
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, contentType: row.content_type, sizeBytes: row.size_bytes, uploadedBy: row.uploaded_by, uploadedByName: row.who, createdAt: row.created_at, url: urlOf(row.id) }));
});

/** One file's bytes, after the access check. Unknown or not theirs reads as not found. */
export const readAttachment = scoped(async function readAttachment(ctx: DomainContext, id: string): Promise<{ readonly name: string; readonly contentType: string; readonly bytes: Buffer }> {
  if (!isUuid(id)) throw notFound('That file');
  const result = await db.execute<{ name: string; content_type: string; data: Buffer | null; entity_type: string; entity_id: string | null; uploaded_by: string | null }>(
    sql`select name, content_type, data, entity_type, entity_id, uploaded_by from ledger.attachments where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`,
  );
  const row = result.rows[0];
  if (!row || !row.data) throw notFound('That file');
  const mine = row.uploaded_by !== null && row.uploaded_by === actorUserId(ctx);
  const allowed =
    row.entity_type === 'settings' ? (await ledgerAccessFor(ctx)).rights.includes('money:read') : row.entity_id === null ? mine : row.entity_type === 'bill' ? await canReadBill(ctx, row.entity_id) : row.entity_type === 'expense' ? await canReadExpense(ctx, row.entity_id) : mine;
  if (!allowed) throw notFound('That file');
  return { name: row.name, contentType: row.content_type, bytes: Buffer.from(row.data) };
});

/** Removes a file from a draft bill (or a file waiting for its bill). Posted bills keep their files. */
export const removeBillFile = scoped(async function removeBillFile(ctx: DomainContext, id: string): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  if (!isUuid(id)) throw notFound('That file');
  await db.transaction(async (tx) => {
    const found = await tx.execute<{ entity_id: string | null; status: string | null; name: string; uploaded_by: string | null }>(
      sql`select a.entity_id, b.status, a.name, a.uploaded_by from ledger.attachments a left join ledger.bills b on b.org_id = a.org_id and b.id = a.entity_id
           where a.org_id = ${ctx.orgId}::uuid and a.id = ${id}::uuid and a.entity_type = 'bill'`,
    );
    const row = found.rows[0];
    if (!row) throw notFound('That file');
    if (row.entity_id === null && row.uploaded_by !== actorUserId(ctx)) throw notFound('That file');
    if (row.status && row.status !== 'draft') throw conflict('This bill is approved, so its files stay with it.');
    await tx.execute(sql`delete from ledger.attachments where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`);
    await logActivity(tx, ctx, { verb: 'attachment.removed', entityType: 'bill', entityId: row.entity_id, before: { attachmentId: id, name: row.name } });
  });
});

/* ------------------------------------------------------------------ expense receipts */

interface ExpenseFacts {
  readonly submittedBy: string | null;
  readonly approverId: string | null;
  readonly status: ExpenseStatus;
}

async function expenseFacts(ctx: DomainContext, expenseId: string): Promise<ExpenseFacts | null> {
  const found = await db.execute<{ submitted_by: string | null; approver_id: string | null; status: ExpenseStatus }>(
    sql`select submitted_by, approver_id, status from ledger.expenses where org_id = ${ctx.orgId}::uuid and id = ${expenseId}::uuid and deleted_at is null`,
  );
  const row = found.rows[0];
  return row ? { submittedBy: row.submitted_by, approverId: row.approver_id, status: row.status } : null;
}

/** May this reader see an expense's receipts? Whoever may see the expense. */
async function canReadExpense(ctx: DomainContext, expenseId: string): Promise<boolean> {
  const facts = await expenseFacts(ctx, expenseId);
  if (!facts) return false;
  const { reach } = await expenseReach(ctx);
  return canSeeExpense(reach, facts, actorUserId(ctx));
}

/**
 * Stores one receipt for an expense. `expenseId` null: the expense is being entered; the file waits,
 * unlinked and only the uploader's, until the expense is saved. Only the person the expense belongs
 * to adds receipts, while it is a draft or sent back.
 */
export const uploadExpenseFile = scoped(async function uploadExpenseFile(ctx: DomainContext, input: { readonly expenseId: string | null; readonly name: string; readonly contentType: string; readonly bytes: Uint8Array }): Promise<AttachmentRow> {
  await requireRight(ctx, 'expense:submit');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) throw invalid('Files can be up to 10 MB. Take the photo again a little smaller.');
  const type = sniffType(input.bytes, input.contentType);
  if (!type) throw invalid('Ledger keeps photos (JPG, PNG, WEBP, HEIC, GIF) and PDF files. This file is something else.');
  if (input.expenseId !== null) {
    if (!isUuid(input.expenseId)) throw notFound('That expense');
    const facts = await expenseFacts(ctx, input.expenseId);
    if (!facts || facts.submittedBy !== actorUserId(ctx)) throw notFound('That expense');
    if (facts.status !== 'draft' && facts.status !== 'rejected') throw conflict('This expense is already sent, so its receipts stay as they are.');
  }
  const name = safeName(input.name);
  return db.transaction(async (tx) => {
    const result = await tx.execute<{ id: string; created_at: string }>(
      sql`insert into ledger.attachments (org_id, entity_type, entity_id, name, content_type, size_bytes, storage, data, uploaded_by)
          values (${ctx.orgId}::uuid, 'expense', ${input.expenseId}::uuid, ${name}, ${type}, ${input.bytes.byteLength}, 'db', ${Buffer.from(input.bytes)}, ${actorUserId(ctx)}::uuid)
          returning id, created_at::text`,
    );
    const row = result.rows[0]!;
    await logActivity(tx, ctx, { verb: 'attachment.added', entityType: 'expense', entityId: input.expenseId, after: { attachmentId: row.id, name, sizeBytes: input.bytes.byteLength } });
    return { id: row.id, name, contentType: type, sizeBytes: input.bytes.byteLength, uploadedBy: actorUserId(ctx), uploadedByName: ctx.userName, createdAt: row.created_at, url: urlOf(row.id) };
  });
});

/** The receipts of one expense, newest first. Empty when the reader may not see it. */
export const listExpenseFiles = scoped(async function listExpenseFiles(ctx: DomainContext, expenseId: string): Promise<readonly AttachmentRow[]> {
  if (!isUuid(expenseId) || !(await canReadExpense(ctx, expenseId))) return [];
  const result = await db.execute<{ id: string; name: string; content_type: string; size_bytes: number; uploaded_by: string | null; who: string | null; created_at: string }>(
    sql`select a.id, a.name, a.content_type, a.size_bytes, a.uploaded_by, u.name as who, a.created_at::text from ledger.attachments a
          left join core."user" u on u.id = a.uploaded_by
         where a.org_id = ${ctx.orgId}::uuid and a.entity_type = 'expense' and a.entity_id = ${expenseId}::uuid order by a.created_at desc`,
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, contentType: row.content_type, sizeBytes: row.size_bytes, uploadedBy: row.uploaded_by, uploadedByName: row.who, createdAt: row.created_at, url: urlOf(row.id) }));
});

/** Removes a receipt from a draft or sent back expense (or one waiting for its expense). Only the person it belongs to. */
export const removeExpenseFile = scoped(async function removeExpenseFile(ctx: DomainContext, id: string): Promise<void> {
  await requireRight(ctx, 'expense:submit');
  if (!isUuid(id)) throw notFound('That file');
  const me = actorUserId(ctx);
  await db.transaction(async (tx) => {
    const found = await tx.execute<{ entity_id: string | null; status: string | null; submitted_by: string | null; name: string; uploaded_by: string | null }>(
      sql`select a.entity_id, x.status, x.submitted_by, a.name, a.uploaded_by from ledger.attachments a left join ledger.expenses x on x.org_id = a.org_id and x.id = a.entity_id
           where a.org_id = ${ctx.orgId}::uuid and a.id = ${id}::uuid and a.entity_type = 'expense'`,
    );
    const row = found.rows[0];
    if (!row) throw notFound('That file');
    const owner = row.entity_id === null ? row.uploaded_by : row.submitted_by;
    if (!me || owner !== me) throw notFound('That file');
    if (row.status && row.status !== 'draft' && row.status !== 'rejected') throw conflict('This expense is already sent, so its receipts stay with it.');
    await tx.execute(sql`delete from ledger.attachments where org_id = ${ctx.orgId}::uuid and id = ${id}::uuid`);
    await logActivity(tx, ctx, { verb: 'attachment.removed', entityType: 'expense', entityId: row.entity_id, before: { attachmentId: id, name: row.name } });
  });
});
