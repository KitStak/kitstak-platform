/**
 * Certifications and skills, the writes (docs/crew/SPEC.md 4.10, 5.6, 6.1 `/skills`, `/people/[id]` Skills tab):
 *   - certification types (`certtype:manage`, admins): code, name, months good for, days of warning, card needed.
 *   - the skills list (`skills:manage`, supervisors): kits, lines, programs and other "trained on" items.
 *   - a person's cards (`skills:manage`, the person's home site in scope): earned, ends (worked out from the
 *     type's months when left blank), a card copy (photo or PDF, at most 5 MB, read through `/api/v1/files/[id]`).
 *   - a person's skill levels: 0 In training, 1 Can do it, 2 Skilled, 3 Can train others.
 *   - requirements on an area, a shift template or a shift (`skills:manage`).
 *   - "Tell me again in a week" on the Ending soon list (a per reader dismissal).
 * Every write logs one activity row (on the person for their cards and skills) in the same transaction.
 */
import 'server-only';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewForAction } from '@kitstak/crew-bridge';
import {
  DocumentRefusedError,
  getDocument,
  purgeDocuments,
  readDocument,
  storeDocument,
} from '@kitstak/documents';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db, type Executor, type Transaction } from '@/server/db';
import { scoped } from '@/server/db/scope';
import {
  areas,
  certificationTypes,
  dismissals,
  people,
  personCertifications,
  personSkills,
  requirements,
  shiftTemplates,
  shifts,
  skills,
} from '@/server/db/schema';
import { conflict, forbidden, invalid, notFound } from '@/server/errors';
import {
  expiresFrom,
  isSkillLevel,
  levelLabel,
  SKILL_KINDS,
  SNOOZE_DAYS,
  type RequirementTarget,
  type SkillKind,
} from '@/lib/certs';
import { isRealDate } from '@/lib/dates';
import { crewAccessFor, requireCrew, type CrewAccess } from './access';
import { logActivity } from './activity';
import { CARD_FILE, crewFiles, fileOf } from './files';
import { siteInScope } from './people';
import { assertVersion, cleanText, inTx, isUuid, type DomainContext } from './_shared';

export const CARD_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
  'application/pdf',
] as const;
export type CardType = (typeof CARD_TYPES)[number];
/** Card copies are at most 5 MB (SPEC 5.8). */
export const CARD_MAX_BYTES = 5 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((value, index) => bytes[index] === value);

/** The type the bytes really are, so a renamed file is never served as something else. */
export function sniffCardType(bytes: Uint8Array, claimed: string): CardType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return 'application/pdf';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x47, 0x49, 0x46])) return 'image/gif';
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

const safeName = (name: string): string =>
  (name.replace(/[\\/\0\r\n"]/g, '_').trim() || 'card').slice(0, 200);

/* People in reach -------------------------------------------------------------------------------- */

interface PersonInReach {
  readonly id: string;
  readonly homeSiteId: string;
  readonly name: string;
  readonly status: string;
}

/** A person the reader may change skills for: live, and at one of a supervisor's sites. */
async function personInReach(
  executor: Executor,
  ctx: DomainContext,
  access: CrewAccess,
  personId: string,
): Promise<PersonInReach> {
  if (!isUuid(personId)) throw notFound('That person');
  const [found] = await executor
    .select({
      id: people.id,
      homeSiteId: people.homeSiteId,
      firstName: people.firstName,
      lastName: people.lastName,
      preferredName: people.preferredName,
      status: people.status,
    })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.id, personId), isNull(people.deletedAt)));
  if (!found) throw notFound('That person');
  if (!siteInScope(access, found.homeSiteId))
    throw forbidden('This person is at a site that is not one of yours.');
  return {
    id: found.id,
    homeSiteId: found.homeSiteId,
    name: `${found.preferredName ?? found.firstName} ${found.lastName}`,
    status: found.status,
  };
}

/* Certification types ---------------------------------------------------------------------------- */

export interface CertTypeInput {
  readonly id?: string | null;
  readonly code: string;
  readonly name: string;
  readonly validMonths?: number | null;
  readonly warnDays?: number | null;
  readonly cardRequired?: boolean;
  readonly version?: number | null;
}

export async function liveCertTypes(executor: Executor, orgId: string) {
  return executor
    .select()
    .from(certificationTypes)
    .where(and(eq(certificationTypes.orgId, orgId), isNull(certificationTypes.deletedAt)))
    .orderBy(asc(certificationTypes.position), asc(certificationTypes.name));
}

export const saveCertType = scoped(async function saveCertType(
  ctx: DomainContext,
  input: CertTypeInput,
): Promise<{ readonly id: string }> {
  await requireCrew(ctx, 'certtype:manage');
  const code = input.code
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^A-Z0-9_]/g, '');
  const name = input.name.trim();
  if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(code))
    throw invalid('A code is 1 to 16 capital letters or digits, starting with a letter, like FORKLIFT.', {
      code: 'Like FORKLIFT or HAZMAT.',
    });
  if (name.length < 1 || name.length > 60)
    throw invalid('Give it a name.', { name: 'Type a name, like Forklift.' });
  const validMonths = input.validMonths ?? null;
  if (validMonths !== null && (!Number.isInteger(validMonths) || validMonths < 1 || validMonths > 240))
    throw invalid('A card is good for 1 to 240 months, or leave it empty when it never ends.', {
      validMonths: 'From 1 to 240.',
    });
  const warnDays = input.warnDays ?? 30;
  if (!Number.isInteger(warnDays) || warnDays < 0 || warnDays > 365)
    throw invalid('Warn from 0 to 365 days before a card ends.', { warnDays: 'From 0 to 365.' });
  const values = { code, name, validMonths, warnDays, cardRequired: input.cardRequired ?? false };
  return inTx(async (tx) => {
    const types = await liveCertTypes(tx, ctx.orgId);
    if (types.some((type) => type.code === code && type.id !== input.id))
      throw conflict('Another certification already uses that code.');
    if (input.id) {
      const current = types.find((type) => type.id === input.id);
      if (!current) throw notFound('That certification');
      assertVersion(current.version, input.version);
      await tx
        .update(certificationTypes)
        .set({ ...values, version: current.version + 1, updatedAt: new Date() })
        .where(and(eq(certificationTypes.orgId, ctx.orgId), eq(certificationTypes.id, current.id)));
      await logActivity(tx, ctx, {
        verb: 'certtype.changed',
        entityType: 'certification_type',
        entityId: current.id,
        before: {
          code: current.code,
          name: current.name,
          validMonths: current.validMonths,
          warnDays: current.warnDays,
          cardRequired: current.cardRequired,
        },
        after: values,
      });
      return { id: current.id };
    }
    const [made] = await tx
      .insert(certificationTypes)
      .values({ orgId: ctx.orgId, ...values, position: types.length })
      .returning({ id: certificationTypes.id });
    await logActivity(tx, ctx, {
      verb: 'certtype.added',
      entityType: 'certification_type',
      entityId: made!.id,
      after: values,
    });
    return { id: made!.id };
  });
});

/** Takes a certification off the lists. People's cards of that type stay on record; its requirements go. */
export const archiveCertType = scoped(async function archiveCertType(
  ctx: DomainContext,
  typeId: string,
): Promise<{ readonly archived: true }> {
  await requireCrew(ctx, 'certtype:manage');
  if (!isUuid(typeId)) throw notFound('That certification');
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(certificationTypes)
      .where(
        and(
          eq(certificationTypes.orgId, ctx.orgId),
          eq(certificationTypes.id, typeId),
          isNull(certificationTypes.deletedAt),
        ),
      );
    if (!current) throw notFound('That certification');
    await tx
      .update(certificationTypes)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(certificationTypes.orgId, ctx.orgId), eq(certificationTypes.id, typeId)));
    await tx
      .delete(requirements)
      .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.certTypeId, typeId)));
    await logActivity(tx, ctx, {
      verb: 'certtype.archived',
      entityType: 'certification_type',
      entityId: typeId,
      before: { code: current.code, name: current.name },
    });
  });
  return { archived: true };
});

/* The skills list -------------------------------------------------------------------------------- */

export interface SkillInput {
  readonly id?: string | null;
  readonly kind: SkillKind;
  readonly name: string;
  readonly areaId?: string | null;
  readonly version?: number | null;
}

export async function liveSkills(executor: Executor, orgId: string) {
  return executor
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, orgId), isNull(skills.deletedAt)))
    .orderBy(asc(skills.kind), asc(skills.position), asc(skills.name));
}

export const saveSkill = scoped(async function saveSkill(
  ctx: DomainContext,
  input: SkillInput,
): Promise<{ readonly id: string }> {
  await requireCrew(ctx, 'skills:manage');
  if (!(SKILL_KINDS as readonly string[]).includes(input.kind))
    throw invalid('Pick kit, line, program or other.', { kind: 'Pick one.' });
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 80)
    throw invalid('Give the skill a name, like Kit A100 or Line 2.', { name: 'Type a name.' });
  return inTx(async (tx) => {
    let areaId: string | null = null;
    if (input.areaId) {
      if (!isUuid(input.areaId)) throw notFound('That area');
      const [area] = await tx
        .select({ id: areas.id })
        .from(areas)
        .where(and(eq(areas.orgId, ctx.orgId), eq(areas.id, input.areaId), isNull(areas.deletedAt)));
      if (!area) throw notFound('That area');
      areaId = area.id;
    }
    const list = await liveSkills(tx, ctx.orgId);
    if (
      list.some(
        (skill) =>
          skill.kind === input.kind &&
          skill.name.toLowerCase() === name.toLowerCase() &&
          skill.id !== input.id,
      )
    )
      throw conflict(`There is already a ${input.kind} called ${name}.`);
    if (input.id) {
      const current = list.find((skill) => skill.id === input.id);
      if (!current) throw notFound('That skill');
      assertVersion(current.version, input.version);
      await tx
        .update(skills)
        .set({ kind: input.kind, name, areaId, version: current.version + 1, updatedAt: new Date() })
        .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, current.id)));
      await logActivity(tx, ctx, {
        verb: 'skill.changed',
        entityType: 'skill',
        entityId: current.id,
        before: { kind: current.kind, name: current.name },
        after: { kind: input.kind, name },
      });
      return { id: current.id };
    }
    const [made] = await tx
      .insert(skills)
      .values({ orgId: ctx.orgId, kind: input.kind, name, areaId, position: list.length })
      .returning({ id: skills.id });
    await logActivity(tx, ctx, {
      verb: 'skill.added',
      entityType: 'skill',
      entityId: made!.id,
      after: { kind: input.kind, name },
    });
    return { id: made!.id };
  });
});

export const archiveSkill = scoped(async function archiveSkill(
  ctx: DomainContext,
  skillId: string,
): Promise<{ readonly archived: true }> {
  await requireCrew(ctx, 'skills:manage');
  if (!isUuid(skillId)) throw notFound('That skill');
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, skillId), isNull(skills.deletedAt)));
    if (!current) throw notFound('That skill');
    await tx
      .update(skills)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, skillId)));
    await tx
      .delete(requirements)
      .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.skillId, skillId)));
    await logActivity(tx, ctx, {
      verb: 'skill.archived',
      entityType: 'skill',
      entityId: skillId,
      before: { kind: current.kind, name: current.name },
    });
  });
  return { archived: true };
});

/* A person's cards ------------------------------------------------------------------------------- */

export interface CertificationInput {
  readonly id?: string | null;
  readonly personId: string;
  readonly typeId: string;
  readonly earnedOn?: string | null;
  /** The last valid day. `undefined`: work it out from the type's months. `null`: it never ends. */
  readonly expiresOn?: string | null;
  readonly note?: string | null;
  readonly version?: number | null;
}

export interface CertWriteOptions {
  readonly source?: 'manual' | 'csv' | 'sample';
  readonly importBatchId?: string | null;
  readonly isSample?: boolean;
}

/** The dates a card will be saved with: a typed end, or the end worked out from the earned date and the type's months. */
export function certDates(
  input: Pick<CertificationInput, 'earnedOn' | 'expiresOn'>,
  validMonths: number | null,
): { readonly earnedOn: string | null; readonly expiresOn: string | null } {
  const earnedOn = input.earnedOn ? input.earnedOn : null;
  if (earnedOn !== null && !isRealDate(earnedOn))
    throw invalid('The earned date is not a real date.', { earnedOn: 'Pick a date.' });
  let expiresOn: string | null;
  if (input.expiresOn === undefined)
    expiresOn = earnedOn && validMonths ? expiresFrom(earnedOn, validMonths) : null;
  else expiresOn = input.expiresOn ? input.expiresOn : null;
  if (expiresOn !== null && !isRealDate(expiresOn))
    throw invalid('The end date is not a real date.', { expiresOn: 'Pick a date.' });
  if (earnedOn && expiresOn && expiresOn < earnedOn)
    throw invalid('A card cannot end before it was earned.', { expiresOn: 'Pick a later date.' });
  return { earnedOn, expiresOn };
}

/** One card written inside a transaction the caller holds (the screens and the import share it). */
export async function writeCertification(
  tx: Transaction,
  ctx: DomainContext,
  access: CrewAccess,
  input: CertificationInput,
  options: CertWriteOptions = {},
): Promise<{ readonly id: string; readonly created: boolean }> {
  const person = await personInReach(tx, ctx, access, input.personId);
  if (!isUuid(input.typeId)) throw notFound('That certification');
  const [type] = await tx
    .select()
    .from(certificationTypes)
    .where(
      and(
        eq(certificationTypes.orgId, ctx.orgId),
        eq(certificationTypes.id, input.typeId),
        isNull(certificationTypes.deletedAt),
      ),
    );
  if (!type) throw notFound('That certification');
  const dates = certDates(input, type.validMonths);
  const note = cleanText(input.note);
  if (note && note.length > 500)
    throw invalid('Keep the note under 500 letters.', { note: 'Shorter, please.' });
  const same = await tx
    .select({ id: personCertifications.id })
    .from(personCertifications)
    .where(
      and(
        eq(personCertifications.orgId, ctx.orgId),
        eq(personCertifications.personId, person.id),
        eq(personCertifications.typeId, type.id),
        isNull(personCertifications.deletedAt),
        dates.earnedOn
          ? eq(personCertifications.earnedOn, dates.earnedOn)
          : isNull(personCertifications.earnedOn),
        input.id ? ne(personCertifications.id, input.id) : undefined,
      ),
    );
  if (same.length > 0) throw conflict(`${person.name} already has a ${type.name} card earned on that date.`);
  if (input.id) {
    if (!isUuid(input.id)) throw notFound('That card');
    const [current] = await tx
      .select()
      .from(personCertifications)
      .where(
        and(
          eq(personCertifications.orgId, ctx.orgId),
          eq(personCertifications.id, input.id),
          eq(personCertifications.personId, person.id),
          isNull(personCertifications.deletedAt),
        ),
      )
      .for('update');
    if (!current) throw notFound('That card');
    assertVersion(current.version, input.version);
    const endChanged = current.expiresOn !== dates.expiresOn;
    await tx
      .update(personCertifications)
      .set({
        typeId: type.id,
        ...dates,
        note,
        version: current.version + 1,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
        ...(endChanged ? { warnedSoonAt: null, warnedExpiredAt: null } : {}),
        ...(options.importBatchId ? { importBatchId: options.importBatchId } : {}),
      })
      .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, current.id)));
    await logActivity(tx, ctx, {
      verb: 'person.cert_changed',
      entityType: 'person_certification',
      entityId: person.id,
      before: { type: type.name, earnedOn: current.earnedOn, expiresOn: current.expiresOn },
      after: { type: type.name, ...dates },
      meta: { certificationId: current.id },
    });
    return { id: current.id, created: false };
  }
  const [made] = await tx
    .insert(personCertifications)
    .values({
      orgId: ctx.orgId,
      personId: person.id,
      typeId: type.id,
      ...dates,
      note,
      source: options.source ?? 'manual',
      importBatchId: options.importBatchId ?? null,
      isSample: options.isSample ?? false,
      createdBy: ctx.userId,
      updatedBy: ctx.userId,
    })
    .returning({ id: personCertifications.id });
  await logActivity(tx, ctx, {
    verb: 'person.cert_added',
    entityType: 'person_certification',
    entityId: person.id,
    after: { type: type.name, ...dates },
    meta: { certificationId: made!.id },
  });
  return { id: made!.id, created: true };
}

export const saveCertification = scoped(async function saveCertification(
  ctx: DomainContext,
  input: CertificationInput,
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'skills:manage');
  const result = await inTx((tx) => writeCertification(tx, ctx, access, input));
  return { id: result.id };
});

async function lockCert(tx: Transaction, ctx: DomainContext, access: CrewAccess, certId: string) {
  if (!isUuid(certId)) throw notFound('That card');
  const [current] = await tx
    .select()
    .from(personCertifications)
    .where(
      and(
        eq(personCertifications.orgId, ctx.orgId),
        eq(personCertifications.id, certId),
        isNull(personCertifications.deletedAt),
      ),
    )
    .for('update');
  if (!current) throw notFound('That card');
  await personInReach(tx, ctx, access, current.personId);
  return current;
}

export const removeCertification = scoped(async function removeCertification(
  ctx: DomainContext,
  certId: string,
): Promise<{ readonly removed: true }> {
  const access = await requireCrew(ctx, 'skills:manage');
  await inTx(async (tx) => {
    const current = await lockCert(tx, ctx, access, certId);
    await tx
      .update(personCertifications)
      .set({
        deletedAt: new Date(),
        updatedBy: ctx.userId,
        updatedAt: new Date(),
        version: current.version + 1,
      })
      .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, current.id)));
    if (current.cardAttachmentId) await dropCard(tx, ctx.orgId, current.id, current.cardAttachmentId);
    const [type] = await tx
      .select({ name: certificationTypes.name })
      .from(certificationTypes)
      .where(and(eq(certificationTypes.orgId, ctx.orgId), eq(certificationTypes.id, current.typeId)));
    await logActivity(tx, ctx, {
      verb: 'person.cert_removed',
      entityType: 'person_certification',
      entityId: current.personId,
      before: { type: type?.name ?? null, earnedOn: current.earnedOn, expiresOn: current.expiresOn },
      meta: { certificationId: current.id },
    });
  });
  return { removed: true };
});

/* Card copies ------------------------------------------------------------------------------------ */

export interface CardFile {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly url: string;
}

export const cardUrl = (attachmentId: string): string => `/api/v1/files/${attachmentId}`;

const CARD_PICK = 'Pick a photo (JPEG, PNG, WebP, GIF or HEIC) or a PDF of the card.';

/** Deletes a card copy for good. Crew never keeps a replaced or removed copy. */
const dropCard = (tx: Transaction, orgId: string, certId: string, fileId: string): Promise<number> =>
  purgeDocuments(tx, crewFiles(orgId), fileOf(CARD_FILE, certId), [fileId]);

/** Stores the photo or PDF of a card, replacing the one it had. */
export const uploadCard = scoped(async function uploadCard(
  ctx: DomainContext,
  input: {
    readonly certId: string;
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): Promise<CardFile> {
  const access = await requireCrew(ctx, 'skills:manage');
  if (input.bytes.byteLength === 0) throw invalid('That file is empty.');
  if (input.bytes.byteLength > CARD_MAX_BYTES)
    throw invalid('A card copy can be up to 5 MB. Take the photo again, a little further away.');
  const type = sniffCardType(input.bytes, input.contentType);
  if (!type) throw invalid(CARD_PICK);
  return inTx(async (tx) => {
    const current = await lockCert(tx, ctx, access, input.certId);
    // The service reads the type from the bytes again and stores what it finds.
    const made = await storeDocument(tx, crewFiles(ctx.orgId), {
      purpose: CARD_FILE,
      record: fileOf(CARD_FILE, current.id),
      links: { personId: current.personId },
      name: safeName(input.name),
      bytes: input.bytes,
      declaredType: type,
      uploadedBy: ctx.userId,
      policy: { maxBytes: CARD_MAX_BYTES, types: CARD_TYPES },
    }).catch((error: unknown) => {
      if (error instanceof DocumentRefusedError) throw invalid(CARD_PICK);
      throw error;
    });
    const name = made.name;
    await tx
      .update(personCertifications)
      .set({
        cardAttachmentId: made.id,
        verifiedBy: ctx.userId,
        verifiedAt: new Date(),
        updatedBy: ctx.userId,
        updatedAt: new Date(),
        version: current.version + 1,
      })
      .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, current.id)));
    if (current.cardAttachmentId) await dropCard(tx, ctx.orgId, current.id, current.cardAttachmentId);
    await logActivity(tx, ctx, {
      verb: 'person.cert_card_added',
      entityType: 'person_certification',
      entityId: current.personId,
      after: { name },
      meta: { certificationId: current.id },
    });
    return {
      id: made.id,
      name,
      contentType: made.contentType,
      sizeBytes: made.sizeBytes,
      url: cardUrl(made.id),
    };
  });
});

export const removeCard = scoped(async function removeCard(
  ctx: DomainContext,
  certId: string,
): Promise<{ readonly removed: true }> {
  const access = await requireCrew(ctx, 'skills:manage');
  await inTx(async (tx) => {
    const current = await lockCert(tx, ctx, access, certId);
    if (!current.cardAttachmentId) return;
    await tx
      .update(personCertifications)
      .set({
        cardAttachmentId: null,
        verifiedBy: null,
        verifiedAt: null,
        updatedBy: ctx.userId,
        updatedAt: new Date(),
        version: current.version + 1,
      })
      .where(and(eq(personCertifications.orgId, ctx.orgId), eq(personCertifications.id, current.id)));
    await dropCard(tx, ctx.orgId, current.id, current.cardAttachmentId);
    await logActivity(tx, ctx, {
      verb: 'person.cert_card_removed',
      entityType: 'person_certification',
      entityId: current.personId,
      meta: { certificationId: current.id },
    });
  });
  return { removed: true };
});

/**
 * One card copy, after the access check (every read). A card can show a birth date or an address, so it
 * is read by the people who manage skills at the person's site and by the person themselves, not by
 * leads and viewers, who see the status only **(choice)**.
 */
export const readCard = scoped(async function readCard(
  ctx: DomainContext,
  attachmentId: string,
): Promise<{ readonly name: string; readonly contentType: string; readonly bytes: Uint8Array }> {
  if (!isUuid(attachmentId)) throw notFound('That file');
  const access = crewForAction(await crewAccessFor(ctx), 'skills:manage');
  // The file's details name the card it belongs to; the card decides who may read it.
  const details = await getDocument(db, crewFiles(ctx.orgId), attachmentId);
  if (!details || details.purpose !== CARD_FILE || details.record?.ownerType !== CARD_FILE)
    throw notFound('That file');
  const certId = details.record.ownerId;
  if (!isUuid(certId)) throw notFound('That file');
  const [found] = await db
    .select({ personId: personCertifications.personId, homeSiteId: people.homeSiteId })
    .from(personCertifications)
    .innerJoin(
      people,
      and(eq(people.orgId, personCertifications.orgId), eq(people.id, personCertifications.personId)),
    )
    .where(
      and(
        eq(personCertifications.orgId, ctx.orgId),
        eq(personCertifications.id, certId),
        eq(personCertifications.cardAttachmentId, attachmentId),
        isNull(personCertifications.deletedAt),
      ),
    );
  if (!found) throw notFound('That file');
  const own = access.linkedPersonId !== null && access.linkedPersonId === found.personId;
  const manages = crewAllows(ctx, access, 'skills:manage') && siteInScope(access, found.homeSiteId);
  if (!own && !manages) throw notFound('That file');
  // The bytes come back only while the file still belongs to the card that was checked.
  const file = await readDocument(db, crewFiles(ctx.orgId), attachmentId, fileOf(CARD_FILE, certId));
  if (!file) throw notFound('That file');
  return { name: file.name, contentType: file.contentType, bytes: file.bytes };
});

/* Skill levels ----------------------------------------------------------------------------------- */

/** Sets one person's level on one skill, or takes the skill off them (`level` null). */
export async function writeSkillLevel(
  tx: Transaction,
  ctx: DomainContext,
  access: CrewAccess,
  input: { readonly personId: string; readonly skillId: string; readonly level: number | null },
  options: { readonly importBatchId?: string | null; readonly isSample?: boolean } = {},
): Promise<{ readonly before: number | null; readonly after: number | null }> {
  const person = await personInReach(tx, ctx, access, input.personId);
  if (!isUuid(input.skillId)) throw notFound('That skill');
  const [skill] = await tx
    .select()
    .from(skills)
    .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, input.skillId), isNull(skills.deletedAt)));
  if (!skill) throw notFound('That skill');
  if (input.level !== null && !isSkillLevel(input.level))
    throw invalid('A level is 0, 1, 2 or 3.', { level: 'Pick a level.' });
  const [current] = await tx
    .select()
    .from(personSkills)
    .where(
      and(
        eq(personSkills.orgId, ctx.orgId),
        eq(personSkills.personId, person.id),
        eq(personSkills.skillId, skill.id),
      ),
    )
    .for('update');
  const before = current?.level ?? null;
  if (before === input.level) return { before, after: before };
  if (input.level === null)
    await tx
      .delete(personSkills)
      .where(and(eq(personSkills.orgId, ctx.orgId), eq(personSkills.id, current!.id)));
  else if (current)
    await tx
      .update(personSkills)
      .set({
        level: input.level,
        setBy: ctx.userId,
        setAt: new Date(),
        updatedAt: new Date(),
        ...(options.importBatchId ? { importBatchId: options.importBatchId } : {}),
      })
      .where(and(eq(personSkills.orgId, ctx.orgId), eq(personSkills.id, current.id)));
  else
    await tx.insert(personSkills).values({
      orgId: ctx.orgId,
      personId: person.id,
      skillId: skill.id,
      level: input.level,
      setBy: ctx.userId,
      importBatchId: options.importBatchId ?? null,
      isSample: options.isSample ?? false,
    });
  await logActivity(tx, ctx, {
    verb: 'person.skill_set',
    entityType: 'person_skill',
    entityId: person.id,
    before: { skill: skill.name, level: before === null ? null : levelLabel(before) },
    after: { skill: skill.name, level: input.level === null ? null : levelLabel(input.level) },
    meta: { skillId: skill.id },
  });
  return { before, after: input.level };
}

export const setSkillLevel = scoped(async function setSkillLevel(
  ctx: DomainContext,
  input: { readonly personId: string; readonly skillId: string; readonly level: number | null },
): Promise<{ readonly level: number | null }> {
  const access = await requireCrew(ctx, 'skills:manage');
  const result = await inTx((tx) => writeSkillLevel(tx, ctx, access, input));
  return { level: result.after };
});

/** The same level on one skill for several people at once (the matrix column menu). */
export const setSkillLevels = scoped(async function setSkillLevels(
  ctx: DomainContext,
  input: { readonly personIds: readonly string[]; readonly skillId: string; readonly level: number | null },
): Promise<{ readonly changed: number }> {
  const access = await requireCrew(ctx, 'skills:manage');
  if (input.personIds.length === 0) throw invalid('Pick at least one person.');
  if (input.personIds.length > 500) throw invalid('Set up to 500 people at a time.');
  return inTx(async (tx) => {
    let changed = 0;
    for (const personId of [...new Set(input.personIds)]) {
      const result = await writeSkillLevel(tx, ctx, access, {
        personId,
        skillId: input.skillId,
        level: input.level,
      });
      if (result.before !== result.after) changed += 1;
    }
    return { changed };
  });
});

/* Requirements ----------------------------------------------------------------------------------- */

export interface RequirementInput {
  readonly targetType: RequirementTarget;
  readonly targetId: string;
  readonly certTypeId?: string | null;
  readonly skillId?: string | null;
  readonly minLevel?: number | null;
}

/** The site of a requirement target, checked to exist in the workspace. */
async function targetSite(
  executor: Executor,
  orgId: string,
  targetType: RequirementTarget,
  targetId: string,
): Promise<{ readonly siteId: string; readonly label: string }> {
  if (!isUuid(targetId)) throw notFound('That place');
  if (targetType === 'area') {
    const [row] = await executor
      .select({ siteId: areas.siteId, name: areas.name })
      .from(areas)
      .where(and(eq(areas.orgId, orgId), eq(areas.id, targetId), isNull(areas.deletedAt)));
    if (!row) throw notFound('That area');
    return { siteId: row.siteId, label: row.name };
  }
  if (targetType === 'shift_template') {
    const [row] = await executor
      .select({ siteId: shiftTemplates.siteId, name: shiftTemplates.name })
      .from(shiftTemplates)
      .where(
        and(
          eq(shiftTemplates.orgId, orgId),
          eq(shiftTemplates.id, targetId),
          isNull(shiftTemplates.deletedAt),
        ),
      );
    if (!row) throw notFound('That shift template');
    return { siteId: row.siteId, label: row.name };
  }
  const [row] = await executor
    .select({ siteId: shifts.siteId, workDate: shifts.workDate })
    .from(shifts)
    .where(and(eq(shifts.orgId, orgId), eq(shifts.id, targetId), isNull(shifts.deletedAt)));
  if (!row) throw notFound('That shift');
  return { siteId: row.siteId, label: `the shift on ${row.workDate}` };
}

export const addRequirement = scoped(async function addRequirement(
  ctx: DomainContext,
  input: RequirementInput,
): Promise<{ readonly id: string }> {
  const access = await requireCrew(ctx, 'skills:manage');
  if (!['area', 'shift_template', 'shift'].includes(input.targetType))
    throw invalid('Pick an area, a shift template or a shift.');
  if (Boolean(input.certTypeId) === Boolean(input.skillId))
    throw invalid('Pick a certification or a skill.', { need: 'Pick one.' });
  return inTx(async (tx) => {
    const target = await targetSite(tx, ctx.orgId, input.targetType, input.targetId);
    if (!siteInScope(access, target.siteId)) throw forbidden('That is at a site that is not one of yours.');
    let label: string;
    let minLevel: number | null = null;
    if (input.certTypeId) {
      if (!isUuid(input.certTypeId)) throw notFound('That certification');
      const [type] = await tx
        .select({ name: certificationTypes.name })
        .from(certificationTypes)
        .where(
          and(
            eq(certificationTypes.orgId, ctx.orgId),
            eq(certificationTypes.id, input.certTypeId),
            isNull(certificationTypes.deletedAt),
          ),
        );
      if (!type) throw notFound('That certification');
      label = `${type.name} card`;
    } else {
      if (!isUuid(input.skillId)) throw notFound('That skill');
      const [skill] = await tx
        .select({ name: skills.name })
        .from(skills)
        .where(and(eq(skills.orgId, ctx.orgId), eq(skills.id, input.skillId!), isNull(skills.deletedAt)));
      if (!skill) throw notFound('That skill');
      minLevel = input.minLevel ?? 1;
      if (!isSkillLevel(minLevel)) throw invalid('A level is 0, 1, 2 or 3.', { minLevel: 'Pick a level.' });
      label = `${skill.name} at ${levelLabel(minLevel)}`;
    }
    const [exists] = await tx
      .select({ id: requirements.id })
      .from(requirements)
      .where(
        and(
          eq(requirements.orgId, ctx.orgId),
          eq(requirements.targetType, input.targetType),
          eq(requirements.targetId, input.targetId),
          input.certTypeId
            ? eq(requirements.certTypeId, input.certTypeId)
            : eq(requirements.skillId, input.skillId!),
        ),
      );
    if (exists) {
      if (minLevel === null) throw conflict(`${target.label} already needs that card.`);
      await tx
        .update(requirements)
        .set({ minLevel, updatedAt: new Date() })
        .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.id, exists.id)));
      await logActivity(tx, ctx, {
        verb: 'requirement.changed',
        entityType: 'requirement',
        entityId: exists.id,
        after: { target: target.label, needs: label },
      });
      return { id: exists.id };
    }
    const [made] = await tx
      .insert(requirements)
      .values({
        orgId: ctx.orgId,
        targetType: input.targetType,
        targetId: input.targetId,
        certTypeId: input.certTypeId ?? null,
        skillId: input.skillId ?? null,
        minLevel,
        createdBy: ctx.userId,
      })
      .returning({ id: requirements.id });
    await logActivity(tx, ctx, {
      verb: 'requirement.added',
      entityType: 'requirement',
      entityId: made!.id,
      after: { target: target.label, needs: label },
    });
    return { id: made!.id };
  });
});

export const removeRequirement = scoped(async function removeRequirement(
  ctx: DomainContext,
  requirementId: string,
): Promise<{ readonly removed: true }> {
  const access = await requireCrew(ctx, 'skills:manage');
  if (!isUuid(requirementId)) throw notFound('That requirement');
  await inTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(requirements)
      .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.id, requirementId)));
    if (!current) throw notFound('That requirement');
    const target = await targetSite(
      tx,
      ctx.orgId,
      current.targetType as RequirementTarget,
      current.targetId,
    ).catch(() => null);
    if (target && !siteInScope(access, target.siteId))
      throw forbidden('That is at a site that is not one of yours.');
    await tx
      .delete(requirements)
      .where(and(eq(requirements.orgId, ctx.orgId), eq(requirements.id, requirementId)));
    await logActivity(tx, ctx, {
      verb: 'requirement.removed',
      entityType: 'requirement',
      entityId: requirementId,
      before: { target: target?.label ?? null },
    });
  });
  return { removed: true };
});

/* Tell me again in a week ------------------------------------------------------------------------ */

export const SNOOZE_KIND = 'cert_ending';

export const snoozeEnding = scoped(async function snoozeEnding(
  ctx: DomainContext,
  certIds: readonly string[],
): Promise<{ readonly until: string }> {
  await requireCrew(ctx, 'skills:manage');
  const ids = [...new Set(certIds)].filter(isUuid);
  if (ids.length === 0) throw invalid('Pick a card.');
  const until = new Date(Date.now() + SNOOZE_DAYS * 86_400_000);
  await inTx(async (tx) => {
    const found = await tx
      .select({ id: personCertifications.id })
      .from(personCertifications)
      .where(and(eq(personCertifications.orgId, ctx.orgId), inArray(personCertifications.id, ids)));
    for (const row of found) {
      const at = and(
        eq(dismissals.orgId, ctx.orgId),
        eq(dismissals.kind, SNOOZE_KIND),
        eq(dismissals.targetId, row.id),
        eq(dismissals.userId, ctx.userId),
      );
      const [had] = await tx.select({ id: dismissals.id }).from(dismissals).where(at);
      if (had)
        await tx.update(dismissals).set({ until, updatedAt: new Date() }).where(eq(dismissals.id, had.id));
      else
        await tx
          .insert(dismissals)
          .values({ orgId: ctx.orgId, kind: SNOOZE_KIND, targetId: row.id, userId: ctx.userId, until });
    }
  });
  return { until: until.toISOString() };
});
