/**
 * The shared documents service (CORE-16, ME-12), on `core.document_files`
 * (packages/db/drizzle/0067_documents.sql).
 *
 * A document is one file of one app in one organization, attached to a record of that app. This
 * package stores, lists, reads and removes files, and owns the rules that must be the same
 * everywhere: what the bytes are (detected, never the browser's word), the file name, the
 * checksum, and the headers a download is sent with.
 *
 * Who may see a file is the app's decision, from the record the file belongs to. So a caller
 * first reads the file's details, checks the person against that record with its own rules, and
 * only then asks for the bytes, naming the record it checked.
 *
 * Tenancy: every statement here names the organization and the app. The caller passes its own
 * database handle (the bridge rule), so a guarded app runs these statements under its own role
 * and row level security.
 */
import { createHash } from 'node:crypto';
import { cutText } from '@kitstak/contracts/cut-text';
import { sql, type SQL } from 'drizzle-orm';

/** The apps that own documents: the licensable apps (`MODULES` in `@kitstak/entitlements`). */
export const DOCUMENT_APPS = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type DocumentApp = (typeof DOCUMENT_APPS)[number];

/** No file is larger than this, whatever an app's own limit says (the SQL CHECK is the same number). */
export const MAX_DOCUMENT_BYTES = 26_214_400;

/** Any drizzle database or transaction handle. */
export interface DocumentExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

/** Whose files a statement touches: one app in one organization. */
export interface DocumentOwner {
  readonly orgId: string;
  readonly app: DocumentApp;
}

/** The record of the app a file belongs to. */
export interface DocumentRecord {
  readonly ownerType: string;
  readonly ownerId: string;
}

/** What an app accepts for one purpose. There is no default: each caller states its own. */
export interface DocumentPolicy {
  /** At most `MAX_DOCUMENT_BYTES`. */
  readonly maxBytes: number;
  /**
   * Content types as this service detects them, such as `image/png` or `application/pdf`. With
   * `UNKNOWN_TYPE` in the list, bytes nothing here recognizes are kept too, as a plain download.
   */
  readonly types: readonly string[];
  /** Default false: an empty file is refused. */
  readonly allowEmpty?: boolean;
}

export interface DocumentInput {
  /** What the file is in the app, such as `certification` or `bill`. */
  readonly purpose: string;
  /** Leave out to store a file that is attached later (`attachDocument`); it then needs `uploadedBy`. */
  readonly record?: DocumentRecord | null;
  /** Further record ids the app filters or cleans up by, such as `{ projectId }`. */
  readonly links?: Record<string, string>;
  readonly name: string;
  readonly bytes: Uint8Array;
  /** What the sender says the file is. Used only to tell apart types the bytes cannot. */
  readonly declaredType?: string | null;
  /** Empty for a file no signed in person sent (a kiosk, a generated export). */
  readonly uploadedBy?: string | null;
  readonly expiresAt?: Date | null;
  readonly policy: DocumentPolicy;
}

export interface DocumentMeta {
  readonly id: string;
  readonly purpose: string;
  readonly record: DocumentRecord | null;
  readonly links: Record<string, string>;
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly uploadedBy: string | null;
  readonly expiresAt: Date | null;
  readonly deletedAt: Date | null;
  readonly createdAt: Date;
}

export interface DocumentContent extends DocumentMeta {
  readonly bytes: Uint8Array;
}

/** What the caller checked the person against before it asked for the bytes. */
export type DocumentAccess = DocumentRecord | { readonly pendingFor: string };

/** A caller passed something this service never stores. Always a bug in the caller, never user input to echo. */
export class DocumentInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentInputError';
  }
}

export type DocumentRefusal = 'empty' | 'too_large' | 'type_unknown' | 'type_not_allowed' | 'name';

/** The file itself is not acceptable. `reason` is for the app to word; the message is not for the screen. */
export class DocumentRefusedError extends Error {
  constructor(
    readonly reason: DocumentRefusal,
    readonly detectedType: string | null = null,
  ) {
    super(`document refused: ${reason}`);
    this.name = 'DocumentRefusedError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE = /^[a-z][a-z0-9_]{0,59}$/;
const LINK_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;
const MAX_IDS = 1000;
const MAX_LINKS = 12;

export const isDocumentApp = (value: unknown): value is DocumentApp =>
  typeof value === 'string' && (DOCUMENT_APPS as readonly string[]).includes(value);

function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value))
    throw new DocumentInputError(`${name} must be a uuid`);
  return value.toLowerCase();
}

function owner(scope: DocumentOwner): DocumentOwner {
  if (!isDocumentApp(scope.app)) throw new DocumentInputError('app is not a known app');
  return { orgId: uuid(scope.orgId, 'orgId'), app: scope.app };
}

function key(value: unknown, name: string): string {
  if (typeof value !== 'string' || !KEY_RE.test(value))
    throw new DocumentInputError(`${name} must be lower case letters, digits and underscores`);
  return value;
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function recordId(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || hasControl(value))
    throw new DocumentInputError(`${name} must be 1 to 200 characters`);
  return value;
}

function record(value: DocumentRecord): DocumentRecord {
  return { ownerType: key(value.ownerType, 'ownerType'), ownerId: recordId(value.ownerId, 'ownerId') };
}

function links(value: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(value ?? {});
  if (entries.length > MAX_LINKS) throw new DocumentInputError(`at most ${MAX_LINKS} links`);
  for (const [name, id] of entries) {
    if (!LINK_KEY_RE.test(name)) throw new DocumentInputError('a link name must be an identifier');
    out[name] = recordId(id, `links.${name}`);
  }
  return out;
}

function rows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows))
    return result.rows as Record<string, unknown>[];
  throw new Error('Unsupported document query result');
}

const dateOrNull = (value: unknown): Date | null =>
  value == null ? null : value instanceof Date ? value : new Date(String(value));

// ---------------------------------------------------------------------------------------------
// What the bytes are
// ---------------------------------------------------------------------------------------------

const ascii = (bytes: Uint8Array, at: number, text: string): boolean => {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
};
const starts = (bytes: Uint8Array, magic: readonly number[]): boolean =>
  bytes.length >= magic.length && magic.every((byte, i) => bytes[i] === byte);

const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'];
const AVIF_BRANDS = ['avif', 'avis'];
const MP4_BRANDS = ['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'MSNV', 'dash'];

/** Bytes this service does not recognize. Stored only for a policy that lists it, and never shown in place. */
export const UNKNOWN_TYPE = 'application/octet-stream';

/** Types that are a zip file underneath; the bytes cannot tell them apart, so the sender's word picks among these only. */
const ZIP_TYPES = [
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];
/** Plain text types. Nothing a browser would run is here: html, svg and scripts are stored as `text/plain`. */
const TEXT_TYPES = ['text/plain', 'text/csv', 'application/json'];
/** Types a browser may show in place. Everything else is always sent as a download. */
const INLINE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
];

function isText(bytes: Uint8Array): boolean {
  for (const byte of bytes) if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * What a file is, from its bytes. The sender's word is used only to pick among types that share
 * the same bytes (zip based office files, plain text kinds), and never widens the answer.
 * Null: nothing this service knows, so nothing it stores.
 */
export function detectContentType(bytes: Uint8Array, declaredType?: string | null): string | null {
  const declared = (declaredType ?? '').split(';')[0]!.trim().toLowerCase();
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) return 'image/gif';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (ascii(bytes, 4, 'ftyp') && HEIC_BRANDS.some((brand) => ascii(bytes, 8, brand))) return 'image/heic';
  if (ascii(bytes, 4, 'ftyp')) {
    if (AVIF_BRANDS.some((brand) => ascii(bytes, 8, brand))) return 'image/avif';
    if (MP4_BRANDS.some((brand) => ascii(bytes, 8, brand))) return 'video/mp4';
    if (ascii(bytes, 8, 'qt  ')) return 'video/quicktime';
    if (ascii(bytes, 8, 'M4A ')) return 'audio/mp4';
  }
  if (starts(bytes, [0x1a, 0x45, 0xdf, 0xa3]))
    for (let at = 4; at < 60; at += 1) if (ascii(bytes, at, 'webm')) return 'video/webm';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'audio/wav';
  if (ascii(bytes, 0, 'ID3')) return 'audio/mpeg';
  // An MP3 with no tag starts with a frame header. Two bytes prove little, so the sender must say so too.
  if (declared === 'audio/mpeg' && bytes[0] === 0xff && [0xfb, 0xfa, 0xf3, 0xf2].includes(bytes[1]!))
    return 'audio/mpeg';
  if (ascii(bytes, 0, '%PDF-')) return 'application/pdf';
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04]))
    return ZIP_TYPES.includes(declared) ? declared : 'application/zip';
  if (bytes.length > 0 && isText(bytes)) return TEXT_TYPES.includes(declared) ? declared : 'text/plain';
  return null;
}

/**
 * A file name safe to store and to send back: the last path part, no control characters, no
 * characters a file system or a header treats specially, at most 200 characters. Null when
 * nothing is left.
 */
export function safeFileName(name: string): string | null {
  const base = name.normalize('NFC').split(/[/\\]/).pop() ?? '';
  let out = '';
  for (const char of base) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    // Direction overrides and isolates can make a name read as another extension.
    if (
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x200e ||
      code === 0x200f
    )
      continue;
    out += '<>:"|?*'.includes(char) ? '_' : char;
  }
  out = cutText(out.trim().replace(/^\.+/, ''), 200).trim();
  return out.length > 0 ? out : null;
}

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function policy(value: DocumentPolicy): DocumentPolicy {
  if (!Number.isInteger(value.maxBytes) || value.maxBytes < 1 || value.maxBytes > MAX_DOCUMENT_BYTES)
    throw new DocumentInputError(`policy.maxBytes must be 1 to ${MAX_DOCUMENT_BYTES}`);
  if (!Array.isArray(value.types) || value.types.length === 0)
    throw new DocumentInputError('policy.types must name at least one content type');
  return value;
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

const META = sql`id, purpose, owner_type, owner_id, links, name, content_type, size_bytes, sha256,
  uploaded_by, expires_at, deleted_at, created_at`;

function meta(row: Record<string, unknown>): DocumentMeta {
  return {
    id: String(row.id),
    purpose: String(row.purpose),
    record:
      row.owner_type == null ? null : { ownerType: String(row.owner_type), ownerId: String(row.owner_id) },
    links: (row.links ?? {}) as Record<string, string>,
    name: String(row.name),
    contentType: String(row.content_type),
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    uploadedBy: row.uploaded_by == null ? null : String(row.uploaded_by),
    expiresAt: dateOrNull(row.expires_at),
    deletedAt: dateOrNull(row.deleted_at),
    createdAt: dateOrNull(row.created_at)!,
  };
}

/**
 * Stores a file. The stored content type is what the bytes are, the name is made safe, and the
 * checksum is taken here. Throws `DocumentRefusedError` for a file the policy does not accept.
 */
export async function storeDocument(
  db: DocumentExecutor,
  scope: DocumentOwner,
  input: DocumentInput,
): Promise<DocumentMeta> {
  const o = owner(scope);
  const rules = policy(input.policy);
  const purpose = key(input.purpose, 'purpose');
  const rec = input.record ? record(input.record) : null;
  const uploadedBy = input.uploadedBy == null ? null : uuid(input.uploadedBy, 'uploadedBy');
  if (!rec && !uploadedBy) throw new DocumentInputError('a file with no record needs uploadedBy');
  const extra = links(input.links);
  if (!(input.bytes instanceof Uint8Array)) throw new DocumentInputError('bytes must be a Uint8Array');
  if (input.expiresAt != null && Number.isNaN(input.expiresAt.getTime()))
    throw new DocumentInputError('expiresAt is not a date');

  const size = input.bytes.byteLength;
  if (size === 0 && !rules.allowEmpty) throw new DocumentRefusedError('empty');
  if (size > rules.maxBytes) throw new DocumentRefusedError('too_large');
  const name = safeFileName(input.name);
  if (!name) throw new DocumentRefusedError('name');
  const contentType =
    size === 0
      ? 'text/plain'
      : (detectContentType(input.bytes, input.declaredType) ??
        (rules.types.includes(UNKNOWN_TYPE) ? UNKNOWN_TYPE : null));
  if (!contentType) throw new DocumentRefusedError('type_unknown');
  if (!rules.types.includes(contentType)) throw new DocumentRefusedError('type_not_allowed', contentType);

  const data = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, size);
  const made = rows(
    await db.execute(sql`
      insert into core.document_files
        (org_id, app, purpose, owner_type, owner_id, links, name, content_type, size_bytes, sha256,
         storage, data, uploaded_by, expires_at, created_at, updated_at)
      values (${o.orgId}::uuid, ${o.app}, ${purpose}, ${rec?.ownerType ?? null}, ${rec?.ownerId ?? null},
        ${JSON.stringify(extra)}::jsonb, ${name}, ${contentType}, ${size}, ${sha256Hex(input.bytes)},
        'db', ${data}, ${uploadedBy}::uuid, ${input.expiresAt?.toISOString() ?? null}::timestamptz,
        clock_timestamp(), clock_timestamp())
      returning ${META}`),
  );
  return meta(made[0]!);
}

/**
 * Attaches a file that was stored with no record. Only the person who sent it can attach it, only
 * once, and only as the purpose it was stored for, since that purpose chose the size and type rules
 * it passed. False when there is no such waiting file of theirs.
 */
export async function attachDocument(
  db: DocumentExecutor,
  scope: DocumentOwner,
  id: string,
  to: DocumentRecord & {
    readonly purpose: string;
    readonly uploadedBy: string;
    readonly links?: Record<string, string>;
  },
): Promise<boolean> {
  const o = owner(scope);
  const rec = record(to);
  const purpose = key(to.purpose, 'purpose');
  const extra = links(to.links);
  const changed = rows(
    await db.execute(sql`
      update core.document_files
         set owner_type = ${rec.ownerType}, owner_id = ${rec.ownerId},
             links = links || ${JSON.stringify(extra)}::jsonb, updated_at = now()
       where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${uuid(id, 'id')}::uuid
         and owner_id is null and deleted_at is null and uploaded_by = ${uuid(to.uploadedBy, 'uploadedBy')}::uuid
         and purpose = ${purpose} and (expires_at is null or expires_at > now())
      returning id`),
  );
  return changed.length === 1;
}

/** One file's details, never its bytes. Includes a file that was put away (`deletedAt`). Null when it is not this app's in this organization. */
export async function getDocument(
  db: DocumentExecutor,
  scope: DocumentOwner,
  id: string,
): Promise<DocumentMeta | null> {
  const o = owner(scope);
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const found = rows(
    await db.execute(sql`
      select ${META} from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${id}::uuid`),
  );
  return found[0] ? meta(found[0]) : null;
}

/**
 * The details of several files by id, never their bytes, in no promised order. For a list that shows
 * the file name beside each record. Ids that are not this app's in this organization, that were put
 * away or that have expired are left out. The caller has already decided the reader may see the records.
 */
export async function getDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  ids: readonly string[],
): Promise<DocumentMeta[]> {
  const o = owner(scope);
  const list = idList(ids);
  if (list.length === 0) return [];
  const found = rows(
    await db.execute(sql`
      select ${META} from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and ${inIds(list)} and deleted_at is null
         and (expires_at is null or expires_at > now())`),
  );
  return found.map(meta);
}

export interface DocumentPageOptions {
  /** The id of the last file of the page before; leave out for the first page. */
  readonly afterId?: string | null;
  /** 1 to 1000. */
  readonly limit: number;
  /** Purposes to leave out, such as the files a reader without pay sight may not list. */
  readonly withoutPurposes?: readonly string[];
}

/**
 * One page of every file of an app in an organization, by id, never the bytes. For an export of
 * the organization's own data. Files that were put away are left out; expired ones are listed
 * until the sweep deletes them, because the export lists what is stored.
 */
export async function pageDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  options: DocumentPageOptions,
): Promise<DocumentMeta[]> {
  const o = owner(scope);
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 1000)
    throw new DocumentInputError('limit must be 1 to 1000');
  const after = options.afterId == null ? null : uuid(options.afterId, 'afterId');
  const without = (options.withoutPurposes ?? []).map((purpose) => key(purpose, 'withoutPurposes'));
  const found = rows(
    await db.execute(sql`
      select ${META} from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and deleted_at is null
         and (${after}::uuid is null or id > ${after}::uuid)
         and purpose not in (select jsonb_array_elements_text(${JSON.stringify(without)}::jsonb))
       order by id
       limit ${options.limit}`),
  );
  return found.map(meta);
}

/** How many files each of these records has, for a list that shows a count. Files that were put away or have expired are not counted. */
export async function countDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  ownerType: string,
  ownerIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const o = owner(scope);
  const type = key(ownerType, 'ownerType');
  if (ownerIds.length > MAX_IDS) throw new DocumentInputError(`at most ${MAX_IDS} ids`);
  const list = ownerIds.map((id) => recordId(id, 'ownerIds'));
  const counts = new Map<string, number>();
  if (list.length === 0) return counts;
  const found = rows(
    await db.execute(sql`
      select owner_id, count(*)::int as n from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and owner_type = ${type}
         and owner_id in (select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))
         and deleted_at is null and (expires_at is null or expires_at > now())
       group by owner_id`),
  );
  for (const row of found) counts.set(String(row.owner_id), Number(row.n));
  return counts;
}

/**
 * Sets labels on one file of a record (merged into what it has), such as whether it goes out with an
 * email. The file's details afterwards, or null when it is not a live file of that record.
 */
export async function labelDocument(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentRecord,
  id: string,
  labels: Record<string, string>,
): Promise<DocumentMeta | null> {
  const o = owner(scope);
  const extra = links(labels);
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const changed = rows(
    await db.execute(sql`
      update core.document_files
         set links = links || ${JSON.stringify(extra)}::jsonb, updated_at = now()
       where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${id}::uuid and ${belongs(of)}
         and deleted_at is null and (expires_at is null or expires_at > now())
      returning ${META}`),
  );
  return changed[0] ? meta(changed[0]) : null;
}

/**
 * Copies the live files of one record onto another record of the same app and organization, as new
 * files with the same bytes, names and labels, in the order they were added. Only files whose bytes
 * are in the database are copied, so no two files ever share one stored object. Returns how many.
 */
export async function copyDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  from: DocumentRecord,
  to: DocumentRecord & { readonly purpose: string },
): Promise<number> {
  const o = owner(scope);
  const source = record(from);
  const target = record(to);
  const purpose = key(to.purpose, 'purpose');
  const made = rows(
    await db.execute(sql`
      insert into core.document_files
        (org_id, app, purpose, owner_type, owner_id, links, name, content_type, size_bytes, sha256,
         storage, data, uploaded_by, expires_at, created_at)
      select org_id, app, ${purpose}, ${target.ownerType}, ${target.ownerId}, links, name, content_type,
             size_bytes, sha256, 'db', data, uploaded_by, expires_at,
             now() + (row_number() over (order by created_at, id)) * interval '1 microsecond'
        from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app}
         and owner_type = ${source.ownerType} and owner_id = ${source.ownerId} and deleted_at is null
         and (expires_at is null or expires_at > now()) and storage = 'db'
      returning id`),
  );
  return made.length;
}

/** The files of one record, oldest first, never their bytes. Files that were put away or have expired are left out. */
export async function listDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentRecord & { readonly purpose?: string },
): Promise<DocumentMeta[]> {
  const o = owner(scope);
  const rec = record(of);
  const purpose = of.purpose == null ? null : key(of.purpose, 'purpose');
  const found = rows(
    await db.execute(sql`
      select ${META} from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app}
         and owner_type = ${rec.ownerType} and owner_id = ${rec.ownerId} and deleted_at is null
         and (expires_at is null or expires_at > now())
         and (${purpose}::text is null or purpose = ${purpose})
       order by created_at, id
       limit 500`),
  );
  return found.map(meta);
}

/**
 * A file with its bytes. `checked` is what the caller authorized the person against: the record
 * the file belongs to, or the uploader of a file that is not attached yet. The bytes come back
 * only while the file still belongs there, so a file moved or attached in between is not
 * returned on a stale check. Null when nothing matches. Throws when the stored bytes no longer
 * match their checksum.
 */
export async function readDocument(
  db: DocumentExecutor,
  scope: DocumentOwner,
  id: string,
  checked: DocumentAccess,
): Promise<DocumentContent | null> {
  const o = owner(scope);
  if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
  const where = belongs(checked);
  const found = rows(
    await db.execute(sql`
      select ${META}, storage, data from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and id = ${id}::uuid
         and deleted_at is null and (expires_at is null or expires_at > now()) and ${where}`),
  );
  const row = found[0];
  if (!row) return null;
  if (row.storage !== 'db' || !(row.data instanceof Uint8Array))
    throw new Error('This document is not stored in the database');
  const bytes = new Uint8Array(row.data.buffer, row.data.byteOffset, row.data.byteLength);
  const details = meta(row);
  if (bytes.byteLength !== details.sizeBytes || sha256Hex(bytes) !== details.sha256)
    throw new Error('Stored document does not match its checksum');
  return { ...details, bytes };
}

/** Puts files of one record away. They stop being listed and read, and can be restored until they are purged. Returns how many. */
export async function removeDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentAccess,
  ids: readonly string[],
): Promise<number> {
  return setDeleted(db, scope, of, ids, true);
}

/** Brings back files that were put away and not purged yet. Returns how many. */
export async function restoreDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentAccess,
  ids: readonly string[],
): Promise<number> {
  return setDeleted(db, scope, of, ids, false);
}

function idList(ids: readonly string[]): string[] {
  if (ids.length > MAX_IDS) throw new DocumentInputError(`at most ${MAX_IDS} ids`);
  return ids.map((id) => uuid(id, 'id'));
}

/** A list bound as one JSON parameter, never spliced into the statement. */
const inIds = (ids: readonly string[]): SQL =>
  sql`id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;

function belongs(of: DocumentAccess): SQL {
  if ('pendingFor' in of)
    return sql`owner_id is null and uploaded_by = ${uuid(of.pendingFor, 'pendingFor')}::uuid`;
  const rec = record(of);
  return sql`owner_type = ${rec.ownerType} and owner_id = ${rec.ownerId}`;
}

async function setDeleted(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentAccess,
  ids: readonly string[],
  deleted: boolean,
): Promise<number> {
  const o = owner(scope);
  const list = idList(ids);
  if (list.length === 0) return 0;
  const changed = rows(
    await db.execute(sql`
      update core.document_files
         set deleted_at = ${deleted ? sql`now()` : sql`null`}, updated_at = now()
       where org_id = ${o.orgId}::uuid and app = ${o.app} and ${inIds(list)} and ${belongs(of)}
         and deleted_at is ${deleted ? sql`null` : sql`not null`}
      returning id`),
  );
  return changed.length;
}

/**
 * Deletes files and their bytes for good. For a record that is itself deleted for good, or a file
 * the app never keeps (a replaced card). Returns how many.
 */
export async function purgeDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  of: DocumentAccess,
  ids?: readonly string[],
): Promise<number> {
  const o = owner(scope);
  const list = ids ? idList(ids) : null;
  if (list && list.length === 0) return 0;
  const gone = rows(
    await db.execute(sql`
      delete from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and ${belongs(of)}
         ${list ? sql`and ${inIds(list)}` : sql``}
      returning id`),
  );
  return gone.length;
}

/**
 * Deletes every file linked to one of these record ids under one link name, such as every file of
 * a deleted project (`projectId`). Returns how many.
 */
export async function purgeLinkedDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  link: string,
  recordIds: readonly string[],
): Promise<number> {
  const o = owner(scope);
  if (!LINK_KEY_RE.test(link)) throw new DocumentInputError('a link name must be an identifier');
  if (recordIds.length > MAX_IDS) throw new DocumentInputError(`at most ${MAX_IDS} ids`);
  const list = recordIds.map((id) => recordId(id, 'recordIds'));
  if (list.length === 0) return 0;
  const gone = rows(
    await db.execute(sql`
      delete from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app} and links ->> ${link} in (select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))
      returning id`),
  );
  return gone.length;
}

/**
 * Deletes every file that belongs to one of these records, whatever each file's purpose. For a set
 * of records an app deletes for good in one go (its sample data). Returns how many.
 */
export async function purgeRecordDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  ownerTypes: readonly string[],
  ownerIds: readonly string[],
): Promise<number> {
  const o = owner(scope);
  const types = ownerTypes.map((type) => key(type, 'ownerTypes'));
  if (ownerIds.length > MAX_IDS) throw new DocumentInputError(`at most ${MAX_IDS} ids`);
  const list = ownerIds.map((id) => recordId(id, 'ownerIds'));
  if (types.length === 0 || list.length === 0) return 0;
  const gone = rows(
    await db.execute(sql`
      delete from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app}
         and owner_type in (select jsonb_array_elements_text(${JSON.stringify(types)}::jsonb))
         and owner_id in (select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))
      returning id`),
  );
  return gone.length;
}

/** Deletes every file of one app in one organization, for an app that removes all of a workspace's data. Returns how many. */
export async function removeAppDocuments(db: DocumentExecutor, scope: DocumentOwner): Promise<number> {
  const o = owner(scope);
  const gone = rows(
    await db.execute(
      sql`delete from core.document_files where org_id = ${o.orgId}::uuid and app = ${o.app} returning id`,
    ),
  );
  return gone.length;
}

export interface SweepOptions {
  /** Files put away longer ago than this many days are deleted for good. */
  readonly deletedDays: number;
  /** Files never attached to a record are deleted after this many days. */
  readonly pendingDays: number;
}

/**
 * The retention sweep of one app in one organization: files past `expires_at`, files put away long
 * enough ago, and uploads nobody attached. Returns how many were deleted.
 *
 * It deletes for good and checks no plan. The caller must hold it back the way every other purge is
 * held (ADR-022): no sweep for an organization whose access to the app is below full, or that is
 * still inside its recovery period, so a lapsed plan never costs anyone their files.
 */
export async function sweepDocuments(
  db: DocumentExecutor,
  scope: DocumentOwner,
  options: SweepOptions,
): Promise<number> {
  const o = owner(scope);
  for (const [name, days] of Object.entries(options))
    if (!Number.isInteger(days) || days < 1 || days > 3650)
      throw new DocumentInputError(`${name} must be 1 to 3650 days`);
  const gone = rows(
    await db.execute(sql`
      delete from core.document_files
       where org_id = ${o.orgId}::uuid and app = ${o.app}
         and (expires_at <= now()
           or deleted_at < now() - make_interval(days => ${options.deletedDays})
           or (owner_id is null and created_at < now() - make_interval(days => ${options.pendingDays})))
      returning id`),
  );
  return gone.length;
}

/**
 * The headers every document download is sent with. The file is shown in place only when the
 * caller asks and the type is one a browser can show safely; anything else is a download. The
 * response is never cached by a shared cache and can run nothing.
 */
export function downloadHeaders(
  file: Pick<DocumentMeta, 'name' | 'contentType' | 'sizeBytes'>,
  options: { readonly inline?: boolean } = {},
): Record<string, string> {
  const inline = options.inline === true && INLINE_TYPES.includes(file.contentType);
  const fallback = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return {
    'Content-Type': inline ? file.contentType : 'application/octet-stream',
    'Content-Length': String(file.sizeBytes),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
  };
}
