/**
 * Crew's files in the shared documents service (`@kitstak/documents`, as app `crew`): card copies,
 * punch photos and payroll files. Every call names the organization and the app, and the record the
 * file belongs to. Who may read a file is decided here in Crew, before the bytes are asked for.
 */
import 'server-only';
import { getDocuments, type DocumentOwner, type DocumentRecord } from '@kitstak/documents';
import type { Executor } from '@/server/db';

/** What a file is in Crew. The same word is the kind of record it belongs to. */
export const CARD_FILE = 'certification';
export const PHOTO_FILE = 'punch_photo';
export const PAYROLL_FILE = 'payroll_export';

export const crewFiles = (orgId: string): DocumentOwner => ({ orgId, app: 'crew' });

export const fileOf = (kind: string, id: string): DocumentRecord => ({ ownerType: kind, ownerId: id });

/** The stored name of each file, for a list that shows it beside its record. */
export async function fileNames(
  executor: Executor,
  orgId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(ids)];
  for (let at = 0; at < unique.length; at += 1000)
    for (const file of await getDocuments(executor, crewFiles(orgId), unique.slice(at, at + 1000)))
      names.set(file.id, file.name);
  return names;
}
