/**
 * Files on bills and expenses (docs/ledger/SPEC.md 5.7): the photo or PDF of a
 * paper bill, the receipt of an expense. Images and PDF only, at most 10 MB. The files are kept by
 * the shared documents service (`@kitstak/documents`, as app `ledger`); every call names the
 * organization, the app and the record the file belongs to. Downloads always go through
 * `GET /api/v1/attachments/[id]`, so access is checked on every read: bills need `ap:read`, or the
 * bill must be in the reader's own approval queue; an expense's receipts are read by whoever may see
 * that expense (`ap:read`, its approver, or the person it belongs to), so a submitter reads only
 * their own receipts.
 */
import 'server-only';
import { cutText } from '@kitstak/contracts/cut-text';
import {
  attachDocument,
  copyDocuments,
  countDocuments,
  DocumentRefusedError,
  getDocument,
  labelDocument,
  listDocuments,
  purgeDocuments,
  purgeRecordDocuments,
  readDocument,
  storeDocument,
  type DocumentMeta,
  type DocumentOwner,
  type DocumentRecord,
} from '@kitstak/documents';
import { sql } from 'drizzle-orm';
import { db, type Executor, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid, notFound } from '@/server/errors';
import { mayLedger, ledgerAccessFor, requireRight } from './access';
import { logActivity } from './activity';
import type { ExpenseStatus } from '@/lib/ledger-enums';
import { canSeeExpense, expenseReach } from './expense-core';
import { actorUserId, isUuid, type DomainContext } from './_shared';

export const ATTACHMENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'application/pdf',
] as const;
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
  if (
    bytes.length > 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  )
    return 'image/webp';
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp' && claimed === 'image/heic')
    return 'image/heic';
  return null;
}

const safeName = (name: string): string => cutText(name.replace(/[\\/\0\r\n"]/g, '_').trim() || 'file', 200);
const urlOf = (id: string) => `/api/v1/attachments/${id}`;

const NOT_A_PHOTO_OR_PDF =
  'Ledger keeps photos (JPG, PNG, WEBP, HEIC, GIF) and PDF files. This file is something else.';

/** What a file is in Ledger. The same word is the kind of record it belongs to. */
const FILE_KINDS = ['bill', 'expense', 'invoice', 'estimate'] as const;
type FileKind = (typeof FILE_KINDS)[number];
/** The invoice logo: one file that belongs to the workspace's settings. */
const LOGO_FILE = 'settings';
/** The label on an invoice or estimate file that says whether it goes out with the email. */
const SEND_LABEL = 'send';

const ledgerFiles = (orgId: string): DocumentOwner => ({ orgId, app: 'ledger' });
/** The service keeps record ids as text, so an id is written the one way Postgres writes a uuid. */
const fileOf = (kind: string, id: string): DocumentRecord => ({ ownerType: kind, ownerId: id.toLowerCase() });
const logoOf = (orgId: string): DocumentRecord => fileOf(LOGO_FILE, orgId);
const sendsWithEmail = (file: DocumentMeta): boolean => file.links[SEND_LABEL] === 'yes';

/** Stores one file after Ledger's own checks. The service reads the type from the bytes again. */
async function keepFile(
  tx: Transaction,
  ctx: DomainContext,
  input: {
    readonly purpose: string;
    readonly record: DocumentRecord | null;
    readonly name: string;
    readonly type: string;
    readonly bytes: Uint8Array;
    readonly maxBytes?: number;
    readonly types?: readonly string[];
    readonly labels?: Record<string, string>;
    readonly refused?: string;
  },
): Promise<DocumentMeta> {
  try {
    return await storeDocument(tx, ledgerFiles(ctx.orgId), {
      purpose: input.purpose,
      record: input.record,
      links: input.labels,
      name: input.name,
      bytes: input.bytes,
      declaredType: input.type,
      uploadedBy: actorUserId(ctx),
      policy: { maxBytes: input.maxBytes ?? MAX_ATTACHMENT_BYTES, types: input.types ?? ATTACHMENT_TYPES },
    });
  } catch (error) {
    if (error instanceof DocumentRefusedError) throw invalid(input.refused ?? NOT_A_PHOTO_OR_PDF);
    throw error;
  }
}

/** The names of the people who sent these files, for the lists that show them. */
async function senderNames(files: readonly DocumentMeta[]): Promise<ReadonlyMap<string, string>> {
  const ids = [...new Set(files.flatMap((file) => (file.uploadedBy ? [file.uploadedBy] : [])))];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const found = await db.execute<{ id: string; name: string }>(
    sql`select id, name from core."user" where id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`,
  );
  for (const row of found.rows) names.set(row.id, row.name);
  return names;
}

const toRow = (file: DocumentMeta, names: ReadonlyMap<string, string>): AttachmentRow => ({
  id: file.id,
  name: file.name,
  contentType: file.contentType,
  sizeBytes: file.sizeBytes,
  uploadedBy: file.uploadedBy,
  uploadedByName: file.uploadedBy ? (names.get(file.uploadedBy) ?? null) : null,
  createdAt: file.createdAt.toISOString(),
  url: urlOf(file.id),
});

const madeRow = (ctx: DomainContext, file: DocumentMeta): AttachmentRow => ({
  ...toRow(file, new Map()),
  uploadedByName: ctx.userName,
});

/** The files of one record as rows, oldest first. */
async function rowsOf(ctx: DomainContext, kind: FileKind, id: string) {
  const files = await listDocuments(db, ledgerFiles(ctx.orgId), fileOf(kind, id));
  const names = await senderNames(files);
  return files.map((file) => ({ file, row: toRow(file, names) }));
}

/** One live file of a kind, with the record it belongs to (null while it waits for its record). */
async function findFile(
  executor: Executor,
  ctx: DomainContext,
  id: string,
  kinds: readonly string[],
): Promise<DocumentMeta | null> {
  const file = await getDocument(executor, ledgerFiles(ctx.orgId), id);
  if (!file || file.deletedAt || !kinds.includes(file.purpose)) return null;
  if (file.record && file.record.ownerType !== file.purpose) return null;
  return file;
}

/**
 * Attaches files that waited for their record (a bill or an expense being entered) once it is saved.
 * Only the saver's own waiting files of that kind are taken; anything else is left where it is.
 */
export const attachWaitingFiles = scoped(async function attachWaitingFiles(
  tx: Transaction,
  ctx: DomainContext,
  kind: 'bill' | 'expense',
  recordId: string,
  ids: readonly string[],
): Promise<void> {
  const by = actorUserId(ctx);
  if (!by) return;
  for (const id of new Set(ids.filter(isUuid)))
    await attachDocument(tx, ledgerFiles(ctx.orgId), id, {
      ...fileOf(kind, recordId),
      purpose: kind,
      uploadedBy: by,
    });
}, 1);

/** How many files each of these records has, for the bill and expense lists. */
export const fileCounts = scoped(async function fileCounts(
  executor: Executor,
  orgId: string,
  kind: 'bill' | 'expense',
  ids: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  for (let at = 0; at < ids.length; at += 1000)
    for (const [id, n] of await countDocuments(executor, ledgerFiles(orgId), kind, ids.slice(at, at + 1000)))
      counts.set(id, n);
  return counts;
}, 1);

/** Deletes for good the files of records that are deleted for good (the sample data). Returns how many. */
export const purgeFilesOf = scoped(async function purgeFilesOf(
  tx: Transaction,
  orgId: string,
  ids: readonly string[],
): Promise<number> {
  let removed = 0;
  for (let at = 0; at < ids.length; at += 1000)
    removed += await purgeRecordDocuments(tx, ledgerFiles(orgId), FILE_KINDS, ids.slice(at, at + 1000));
  return removed;
}, 1);

/** The estimate's files go on the invoice it becomes, ticked as they were. */
export const copyEstimateFiles = scoped(async function copyEstimateFiles(
  tx: Transaction,
  orgId: string,
  estimateId: string,
  invoiceId: string,
): Promise<number> {
  return copyDocuments(tx, ledgerFiles(orgId), fileOf('estimate', estimateId), {
    ...fileOf('invoice', invoiceId),
    purpose: 'invoice',
  });
}, 1);

/** The files on an invoice or estimate that are ticked "Send with the email", oldest first, up to a size. */
export const filesToSend = scoped(async function filesToSend(
  ctx: DomainContext,
  kind: 'invoice' | 'estimate',
  id: string,
  maxBytes: number,
): Promise<readonly { name: string; contentType: string; content: Uint8Array }[]> {
  const scope = ledgerFiles(ctx.orgId);
  const record = fileOf(kind, id);
  const out: { name: string; contentType: string; content: Uint8Array }[] = [];
  let total = 0;
  for (const file of await listDocuments(db, scope, record)) {
    if (!sendsWithEmail(file)) continue;
    total += file.sizeBytes;
    if (total > maxBytes) break;
    const read = await readDocument(db, scope, file.id, record);
    if (read) out.push({ name: read.name, contentType: read.contentType, content: read.bytes });
  }
  return out;
});

/** Stores the invoice logo and returns its id. The caller points settings at it. */
export const keepLogo = scoped(async function keepLogo(
  tx: Transaction,
  ctx: DomainContext,
  input: {
    readonly name: string;
    readonly type: string;
    readonly bytes: Uint8Array;
    readonly maxBytes: number;
    readonly refused: string;
  },
): Promise<string> {
  const file = await keepFile(tx, ctx, {
    purpose: LOGO_FILE,
    record: logoOf(ctx.orgId),
    name: input.name,
    type: input.type,
    bytes: input.bytes,
    maxBytes: input.maxBytes,
    types: ['image/png', 'image/jpeg'],
    refused: input.refused,
  });
  return file.id;
}, 1);

/** Deletes a logo file for good. Ledger never keeps a replaced or removed logo. */
export const dropLogo = scoped(async function dropLogo(
  tx: Transaction,
  orgId: string,
  id: string,
): Promise<number> {
  return purgeDocuments(tx, ledgerFiles(orgId), logoOf(orgId), [id]);
}, 1);

/** The logo an invoice or estimate prints, or null when settings point at none. */
export const readLogo = scoped(async function readLogo(
  executor: Executor,
  orgId: string,
  id: string | null,
): Promise<{ readonly contentType: string; readonly data: Uint8Array } | null> {
  if (!id) return null;
  const file = await readDocument(executor, ledgerFiles(orgId), id, logoOf(orgId));
  return file ? { contentType: file.contentType, data: file.bytes } : null;
}, 1);

/** May this reader see a bill's files? `ap:read`, or the bill is in their own approval queue. */
async function canReadBill(ctx: DomainContext, billId: string | null): Promise<boolean> {
  const access = await ledgerAccessFor(ctx);
  if (mayLedger(ctx, access, 'ap:read')) return true;
  if (!billId || !mayLedger(ctx, access, 'ap:queue')) return false;
  const found = await db.execute(
    sql`select 1 from ledger.bills where org_id = ${ctx.orgId}::uuid and id = ${billId}::uuid and approver_id = ${ctx.userId}::uuid`,
  );
  return found.rows.length > 0;
}

/**
 * Stores one file for a bill. `billId` null: the bill is being entered and does not exist yet; the
 * file waits, unlinked and only the uploader's, until the bill is saved.
 */
export const uploadBillFile = scoped(async function uploadBillFile(
  ctx: DomainContext,
  input: {
    readonly billId: string | null;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<AttachmentRow> {
  await requireRight(ctx, 'bill:enter');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw invalid('Files can be up to 10 MB. Take a smaller photo, or save the PDF smaller.');
  const type = sniffType(input.bytes, input.contentType);
  if (!type) throw invalid(NOT_A_PHOTO_OR_PDF);
  if (input.billId !== null) {
    if (!isUuid(input.billId)) throw notFound('That bill');
    const bill = await db.execute<{ status: string }>(
      sql`select status from ledger.bills where org_id = ${ctx.orgId}::uuid and id = ${input.billId}::uuid and deleted_at is null`,
    );
    if (!bill.rows[0]) throw notFound('That bill');
  }
  return db.transaction(async (tx) => {
    const file = await keepFile(tx, ctx, {
      purpose: 'bill',
      record: input.billId === null ? null : fileOf('bill', input.billId),
      name: safeName(input.name),
      type,
      bytes: input.bytes,
    });
    await logActivity(tx, ctx, {
      verb: 'attachment.added',
      entityType: 'bill',
      entityId: input.billId,
      after: { attachmentId: file.id, name: file.name, sizeBytes: file.sizeBytes },
    });
    return madeRow(ctx, file);
  });
});

/** The files of one bill, newest first (reader checked by the caller's bill read). */
export const listBillFiles = scoped(async function listBillFiles(
  ctx: DomainContext,
  billId: string,
): Promise<readonly AttachmentRow[]> {
  if (!isUuid(billId) || !(await canReadBill(ctx, billId))) return [];
  return (await rowsOf(ctx, 'bill', billId)).map((found) => found.row).reverse();
});

/** One file's bytes, after the access check. Unknown or not theirs reads as not found. */
export const readAttachment = scoped(async function readAttachment(
  ctx: DomainContext,
  id: string,
): Promise<{ readonly name: string; readonly contentType: string; readonly bytes: Buffer }> {
  if (!isUuid(id)) throw notFound('That file');
  // The file's details name what it is and the record it belongs to; that record decides who reads it.
  const file = await findFile(db, ctx, id, [...FILE_KINDS, LOGO_FILE]);
  if (!file) throw notFound('That file');
  const me = actorUserId(ctx);
  const mine = file.uploadedBy !== null && file.uploadedBy === me;
  const record = file.record;
  const allowed =
    record === null
      ? mine
      : file.purpose === LOGO_FILE || file.purpose === 'invoice' || file.purpose === 'estimate'
        ? mayLedger(ctx, await ledgerAccessFor(ctx), 'money:read')
        : file.purpose === 'bill'
          ? await canReadBill(ctx, record.ownerId)
          : await canReadExpense(ctx, record.ownerId);
  if (!allowed) throw notFound('That file');
  // The bytes come back only while the file still belongs where the check was made.
  const read = await readDocument(db, ledgerFiles(ctx.orgId), id, record ?? { pendingFor: me! });
  if (!read) throw notFound('That file');
  return { name: read.name, contentType: read.contentType, bytes: Buffer.from(read.bytes) };
});

/** Removes a file from a draft bill (or a file waiting for its bill). Posted bills keep their files. */
export const removeBillFile = scoped(async function removeBillFile(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'bill:enter');
  if (!isUuid(id)) throw notFound('That file');
  const me = actorUserId(ctx);
  await db.transaction(async (tx) => {
    const file = await findFile(tx, ctx, id, ['bill']);
    if (!file) throw notFound('That file');
    const billId = file.record?.ownerId ?? null;
    if (billId === null && (!me || file.uploadedBy !== me)) throw notFound('That file');
    if (billId !== null) {
      const bill = await tx.execute<{ status: string }>(
        sql`select status from ledger.bills where org_id = ${ctx.orgId}::uuid and id = ${billId}::uuid for update`,
      );
      const status = bill.rows[0]?.status;
      if (status && status !== 'draft') throw conflict('This bill is approved, so its files stay with it.');
    }
    const gone = await purgeDocuments(tx, ledgerFiles(ctx.orgId), file.record ?? { pendingFor: me! }, [id]);
    if (gone === 0) throw notFound('That file');
    await logActivity(tx, ctx, {
      verb: 'attachment.removed',
      entityType: 'bill',
      entityId: billId,
      before: { attachmentId: id, name: file.name },
    });
  });
});

/* ------------------------------------------------------------------ expense receipts */

interface ExpenseFacts {
  readonly submittedBy: string | null;
  readonly approverId: string | null;
  readonly status: ExpenseStatus;
}

async function expenseFacts(ctx: DomainContext, expenseId: string): Promise<ExpenseFacts | null> {
  const found = await db.execute<{
    submitted_by: string | null;
    approver_id: string | null;
    status: ExpenseStatus;
  }>(
    sql`select submitted_by, approver_id, status from ledger.expenses where org_id = ${ctx.orgId}::uuid and id = ${expenseId}::uuid and deleted_at is null`,
  );
  const row = found.rows[0];
  return row ? { submittedBy: row.submitted_by, approverId: row.approver_id, status: row.status } : null;
}

/** May this reader see an expense's receipts? Whoever may see the expense. */
async function canReadExpense(ctx: DomainContext, expenseId: string): Promise<boolean> {
  if (!isUuid(expenseId)) return false;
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
export const uploadExpenseFile = scoped(async function uploadExpenseFile(
  ctx: DomainContext,
  input: {
    readonly expenseId: string | null;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<AttachmentRow> {
  await requireRight(ctx, 'expense:submit');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw invalid('Files can be up to 10 MB. Take the photo again a little smaller.');
  const type = sniffType(input.bytes, input.contentType);
  if (!type) throw invalid(NOT_A_PHOTO_OR_PDF);
  if (input.expenseId !== null) {
    if (!isUuid(input.expenseId)) throw notFound('That expense');
    const facts = await expenseFacts(ctx, input.expenseId);
    if (!facts || facts.submittedBy !== actorUserId(ctx)) throw notFound('That expense');
    if (facts.status !== 'draft' && facts.status !== 'rejected')
      throw conflict('This expense is already sent, so its receipts stay as they are.');
  }
  return db.transaction(async (tx) => {
    const file = await keepFile(tx, ctx, {
      purpose: 'expense',
      record: input.expenseId === null ? null : fileOf('expense', input.expenseId),
      name: safeName(input.name),
      type,
      bytes: input.bytes,
    });
    await logActivity(tx, ctx, {
      verb: 'attachment.added',
      entityType: 'expense',
      entityId: input.expenseId,
      after: { attachmentId: file.id, name: file.name, sizeBytes: file.sizeBytes },
    });
    return madeRow(ctx, file);
  });
});

/** The receipts of one expense, newest first. Empty when the reader may not see it. */
export const listExpenseFiles = scoped(async function listExpenseFiles(
  ctx: DomainContext,
  expenseId: string,
): Promise<readonly AttachmentRow[]> {
  if (!isUuid(expenseId) || !(await canReadExpense(ctx, expenseId))) return [];
  return (await rowsOf(ctx, 'expense', expenseId)).map((found) => found.row).reverse();
});

/** Removes a receipt from a draft or sent back expense (or one waiting for its expense). Only the person it belongs to. */
export const removeExpenseFile = scoped(async function removeExpenseFile(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'expense:submit');
  if (!isUuid(id)) throw notFound('That file');
  const me = actorUserId(ctx);
  await db.transaction(async (tx) => {
    const file = await findFile(tx, ctx, id, ['expense']);
    if (!file) throw notFound('That file');
    const expenseId = file.record?.ownerId ?? null;
    let owner = file.uploadedBy;
    let status: string | null = null;
    if (expenseId !== null) {
      const expense = await tx.execute<{ status: string; submitted_by: string | null }>(
        sql`select status, submitted_by from ledger.expenses where org_id = ${ctx.orgId}::uuid and id = ${expenseId}::uuid for update`,
      );
      owner = expense.rows[0]?.submitted_by ?? null;
      status = expense.rows[0]?.status ?? null;
    }
    if (!me || owner !== me) throw notFound('That file');
    if (status && status !== 'draft' && status !== 'rejected')
      throw conflict('This expense is already sent, so its receipts stay with it.');
    const gone = await purgeDocuments(tx, ledgerFiles(ctx.orgId), file.record ?? { pendingFor: me }, [id]);
    if (gone === 0) throw notFound('That file');
    await logActivity(tx, ctx, {
      verb: 'attachment.removed',
      entityType: 'expense',
      entityId: expenseId,
      before: { attachmentId: id, name: file.name },
    });
  });
});

/** A file on an invoice, and whether it goes out with the invoice email. */
export interface InvoiceFileRow extends AttachmentRow {
  readonly sendWithEmail: boolean;
}

type DocumentKind = 'invoice' | 'estimate';

/** Stores one file on an invoice or an estimate after the checks; "Send with the email" starts on. */
async function storeDocumentFile(
  ctx: DomainContext,
  kind: DocumentKind,
  input: {
    readonly documentId: string;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<InvoiceFileRow> {
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw invalid('Files can be up to 10 MB. Take a smaller photo, or save the PDF smaller.');
  const type = sniffType(input.bytes, input.contentType);
  if (!type) throw invalid(NOT_A_PHOTO_OR_PDF);
  return db.transaction(async (tx) => {
    const file = await keepFile(tx, ctx, {
      purpose: kind,
      record: fileOf(kind, input.documentId),
      name: safeName(input.name),
      type,
      bytes: input.bytes,
      labels: { [SEND_LABEL]: 'yes' },
    });
    await logActivity(tx, ctx, {
      verb: 'attachment.added',
      entityType: kind,
      entityId: input.documentId,
      after: { attachmentId: file.id, name: file.name, sizeBytes: file.sizeBytes },
    });
    return { ...madeRow(ctx, file), sendWithEmail: true };
  });
}

/**
 * Stores one file on an invoice or credit note (a signed work order, a delivery photo). It goes out
 * with the next email when `sendWithEmail` is on, which it is by default.
 */
export const uploadInvoiceFile = scoped(async function uploadInvoiceFile(
  ctx: DomainContext,
  input: {
    readonly invoiceId: string;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<InvoiceFileRow> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(input.invoiceId)) throw notFound('That invoice');
  const invoice = await db.execute<{ status: string }>(
    sql`select status from ledger.invoices where org_id = ${ctx.orgId}::uuid and id = ${input.invoiceId}::uuid`,
  );
  const status = invoice.rows[0]?.status;
  if (!status) throw notFound('That invoice');
  if (status === 'void') throw conflict('This invoice is voided, so nothing more can be added to it.');
  return storeDocumentFile(ctx, 'invoice', { ...input, documentId: input.invoiceId });
});

/**
 * Stores one file on an estimate (a drawing, a photo of the site). It goes with the estimate email
 * when ticked, and moves to the invoice the estimate becomes.
 */
export const uploadEstimateFile = scoped(async function uploadEstimateFile(
  ctx: DomainContext,
  input: {
    readonly estimateId: string;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<InvoiceFileRow> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(input.estimateId)) throw notFound('That estimate');
  const estimate = await db.execute<{ status: string }>(
    sql`select status from ledger.estimates where org_id = ${ctx.orgId}::uuid and id = ${input.estimateId}::uuid and deleted_at is null`,
  );
  const status = estimate.rows[0]?.status;
  if (!status) throw notFound('That estimate');
  if (status === 'invoiced')
    throw conflict(
      'This estimate is already an invoice, and its files moved there. Add the file to the invoice.',
    );
  return storeDocumentFile(ctx, 'estimate', { ...input, documentId: input.estimateId });
});

/** The files on one invoice, oldest first (the order they go out in). */
export const listInvoiceFiles = scoped(async function listInvoiceFiles(
  ctx: DomainContext,
  invoiceId: string,
): Promise<readonly InvoiceFileRow[]> {
  return listDocumentFiles(ctx, 'invoice', invoiceId);
});

/** The files on one estimate, oldest first. */
export const listEstimateFiles = scoped(async function listEstimateFiles(
  ctx: DomainContext,
  estimateId: string,
): Promise<readonly InvoiceFileRow[]> {
  return listDocumentFiles(ctx, 'estimate', estimateId);
});

async function listDocumentFiles(
  ctx: DomainContext,
  kind: DocumentKind,
  invoiceId: string,
): Promise<readonly InvoiceFileRow[]> {
  if (!isUuid(invoiceId) || !mayLedger(ctx, await ledgerAccessFor(ctx), 'money:read')) return [];
  return (await rowsOf(ctx, kind, invoiceId)).map(({ file, row }) => ({
    ...row,
    sendWithEmail: sendsWithEmail(file),
  }));
}

/** Ticks or clears "Send with the email" on one invoice or estimate file. */
export const setInvoiceFileSend = scoped(async function setInvoiceFileSend(
  ctx: DomainContext,
  id: string,
  send: boolean,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(id)) throw notFound('That file');
  await db.transaction(async (tx) => {
    const file = await findFile(tx, ctx, id, ['invoice', 'estimate']);
    if (!file?.record) throw notFound('That file');
    const changed = await labelDocument(tx, ledgerFiles(ctx.orgId), file.record, id, {
      [SEND_LABEL]: send ? 'yes' : 'no',
    });
    if (!changed) throw notFound('That file');
    await logActivity(tx, ctx, {
      verb: send ? 'attachment.send_on' : 'attachment.send_off',
      entityType: file.purpose as DocumentKind,
      entityId: file.record.ownerId,
      after: { attachmentId: id, name: file.name },
    });
  });
});

/** Removes a file from an invoice or an estimate. Files already emailed stay in the customer's inbox; Ledger keeps the email record. */
export const removeInvoiceFile = scoped(async function removeInvoiceFile(
  ctx: DomainContext,
  id: string,
): Promise<void> {
  await requireRight(ctx, 'invoice:write');
  if (!isUuid(id)) throw notFound('That file');
  await db.transaction(async (tx) => {
    const file = await findFile(tx, ctx, id, ['invoice', 'estimate']);
    if (!file?.record) throw notFound('That file');
    const gone = await purgeDocuments(tx, ledgerFiles(ctx.orgId), file.record, [id]);
    if (gone === 0) throw notFound('That file');
    await logActivity(tx, ctx, {
      verb: 'attachment.removed',
      entityType: file.purpose as DocumentKind,
      entityId: file.record.ownerId,
      before: { attachmentId: id, name: file.name },
    });
  });
});
