/**
 * Settings, General (docs/ledger/SPEC.md 6): the company name and address on every invoice, the
 * payment instructions printed at its foot, the time zone and working days that date everything
 * and time reminders, and the KitStak footer on PDFs. A save writes `settings.changed`.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/server/db';
import { scoped } from '@/server/db/scope';
import { conflict, invalid } from '@/server/errors';
import { requireRight } from './access';
import { logActivity } from './activity';
import { sniffType } from './attachments';
import { cleanAddress, type PostalAddress } from './customers';
import { actorUserId, type DomainContext } from './_shared';

export interface GeneralSettings {
  readonly companyName: string | null;
  readonly orgName: string;
  readonly address: PostalAddress | null;
  readonly remitText: string | null;
  readonly timezone: string;
  readonly workingDays: readonly number[];
  readonly pdfFooterEnabled: boolean;
  /** The logo printed on invoices, served at `/api/v1/attachments/<id>`. */
  readonly logoUrl: string | null;
  readonly version: number;
}

export interface GeneralInput {
  readonly companyName: string | null;
  readonly address: PostalAddress | null;
  readonly remitText: string | null;
  readonly timezone: string;
  readonly workingDays: readonly number[];
  readonly pdfFooterEnabled: boolean;
}

/** True when the runtime knows the zone (IANA names such as America/Chicago). */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(zone);
  } catch {
    return false;
  }
}

export const getGeneralSettings = scoped(async function getGeneralSettings(
  ctx: DomainContext,
): Promise<GeneralSettings> {
  const result = await db.execute<{
    company_name: string | null;
    org_name: string;
    company_address: PostalAddress | null;
    remit_text: string | null;
    timezone: string;
    working_days: number[];
    pdf_footer_enabled: boolean;
    logo_attachment_id: string | null;
    version: number;
  }>(
    sql`select s.company_name, o.name as org_name, s.company_address, s.remit_text, s.timezone, s.working_days, s.pdf_footer_enabled, s.logo_attachment_id, s.version
          from ledger.settings s join core.organization o on o.id = s.org_id where s.org_id = ${ctx.orgId}::uuid`,
  );
  const row = result.rows[0];
  if (!row) throw conflict('Ledger is not set up for this workspace yet.');
  return {
    companyName: row.company_name,
    orgName: row.org_name,
    address: row.company_address,
    remitText: row.remit_text,
    timezone: row.timezone,
    workingDays: row.working_days ?? [1, 2, 3, 4, 5],
    pdfFooterEnabled: row.pdf_footer_enabled,
    logoUrl: row.logo_attachment_id ? `/api/v1/attachments/${row.logo_attachment_id}` : null,
    version: row.version,
  };
});

const text = (value: string | null, max: number): string | null => {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed.slice(0, max);
};

/** Saves General. `version` is the one the person saw; a newer save wins only after a reload. */
export const saveGeneralSettings = scoped(async function saveGeneralSettings(
  ctx: DomainContext,
  input: GeneralInput,
  version: number,
): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  if (!isTimeZone(input.timezone))
    throw invalid('Pick a time zone from the list.', { timezone: 'Pick a time zone.' });
  const days = [...new Set(input.workingDays)]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort();
  if (days.length === 0)
    throw invalid('Pick at least one working day.', { workingDays: 'Pick at least one day.' });
  const after = {
    companyName: text(input.companyName, 200),
    address: cleanAddress(input.address),
    remitText: text(input.remitText, 2000),
    timezone: input.timezone,
    workingDays: days,
    pdfFooterEnabled: input.pdfFooterEnabled,
  };
  await db.transaction(async (tx) => {
    const found = await tx.execute<{
      version: number;
      company_name: string | null;
      company_address: PostalAddress | null;
      remit_text: string | null;
      timezone: string;
      working_days: number[];
      pdf_footer_enabled: boolean;
    }>(
      sql`select version, company_name, company_address, remit_text, timezone, working_days, pdf_footer_enabled from ledger.settings where org_id = ${ctx.orgId}::uuid for update`,
    );
    const row = found.rows[0];
    if (!row) throw conflict('Ledger is not set up for this workspace yet.');
    if (row.version !== version)
      throw conflict('Someone else changed these settings. Here are the new ones.');
    await tx.execute(
      sql`update ledger.settings set company_name = ${after.companyName}, company_address = ${after.address ? JSON.stringify(after.address) : null}::jsonb, remit_text = ${after.remitText},
                 timezone = ${after.timezone}, working_days = ${`{${days.join(',')}}`}::smallint[], pdf_footer_enabled = ${after.pdfFooterEnabled}, version = version + 1, updated_at = now()
           where org_id = ${ctx.orgId}::uuid`,
    );
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'settings',
      before: {
        section: 'general',
        companyName: row.company_name,
        address: row.company_address,
        remitText: row.remit_text,
        timezone: row.timezone,
        workingDays: row.working_days,
        pdfFooterEnabled: row.pdf_footer_enabled,
      },
      after: { section: 'general', ...after },
    });
  });
});

/** Largest logo Ledger keeps: invoices print it small, so 1 MB is plenty. */
export const MAX_LOGO_BYTES = 1024 * 1024;

/** Stores the invoice logo (PNG or JPG) and points settings at it; the old one is removed. */
export const uploadLogo = scoped(async function uploadLogo(
  ctx: DomainContext,
  input: { readonly name: string; readonly contentType: string; readonly bytes: Uint8Array },
): Promise<{ readonly url: string }> {
  await requireRight(ctx, 'settings:manage');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > MAX_LOGO_BYTES)
    throw invalid('A logo can be up to 1 MB. Save it smaller and try again.');
  const type = sniffType(input.bytes, input.contentType);
  if (type !== 'image/png' && type !== 'image/jpeg') throw invalid('Use a PNG or JPG for the logo.');
  const name = input.name.replace(/[^\w. ()+-]/g, '').slice(0, 120) || 'logo';
  return db.transaction(async (tx) => {
    const before = await tx.execute<{ logo_attachment_id: string | null }>(
      sql`select logo_attachment_id from ledger.settings where org_id = ${ctx.orgId}::uuid for update`,
    );
    const old = before.rows[0]?.logo_attachment_id ?? null;
    const inserted = await tx.execute<{ id: string }>(
      sql`insert into ledger.attachments (org_id, entity_type, entity_id, name, content_type, size_bytes, storage, data, uploaded_by)
          values (${ctx.orgId}::uuid, 'settings', null, ${name}, ${type}, ${input.bytes.byteLength}, 'db', ${Buffer.from(input.bytes)}, ${actorUserId(ctx)}::uuid)
          returning id`,
    );
    const id = inserted.rows[0]!.id;
    await tx.execute(
      sql`update ledger.settings set logo_attachment_id = ${id}::uuid, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid`,
    );
    if (old)
      await tx.execute(
        sql`delete from ledger.attachments where org_id = ${ctx.orgId}::uuid and id = ${old}::uuid and entity_type = 'settings'`,
      );
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'settings',
      before: { section: 'general', logo: old },
      after: { section: 'general', logo: id, name },
    });
    return { url: `/api/v1/attachments/${id}` };
  });
});

/** Takes the logo off invoices. */
export const removeLogo = scoped(async function removeLogo(ctx: DomainContext): Promise<void> {
  await requireRight(ctx, 'settings:manage');
  await db.transaction(async (tx) => {
    const before = await tx.execute<{ logo_attachment_id: string | null }>(
      sql`select logo_attachment_id from ledger.settings where org_id = ${ctx.orgId}::uuid for update`,
    );
    const old = before.rows[0]?.logo_attachment_id ?? null;
    if (!old) return;
    await tx.execute(
      sql`update ledger.settings set logo_attachment_id = null, version = version + 1, updated_at = now() where org_id = ${ctx.orgId}::uuid`,
    );
    await tx.execute(
      sql`delete from ledger.attachments where org_id = ${ctx.orgId}::uuid and id = ${old}::uuid and entity_type = 'settings'`,
    );
    await logActivity(tx, ctx, {
      verb: 'settings.changed',
      entityType: 'settings',
      before: { section: 'general', logo: old },
      after: { section: 'general', logo: null },
    });
  });
});
