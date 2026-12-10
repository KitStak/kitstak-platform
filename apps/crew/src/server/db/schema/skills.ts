/** 5.6 Skills (migration 0007): certification types, person certifications, skills, person skills and requirements. */
import { boolean, date, smallint, text, uuid } from 'drizzle-orm/pg-core';
import { base, crewSchema, deletedAt, src, tstz, version } from './_shared';

export const certificationTypes = crewSchema.table('certification_types', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  validMonths: smallint('valid_months'),
  warnDays: smallint('warn_days').notNull().default(30),
  cardRequired: boolean('card_required').notNull().default(false),
  position: smallint('position').notNull().default(0),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
  deletedAt: deletedAt(),
});

export const personCertifications = crewSchema.table('person_certifications', {
  ...base(),
  personId: uuid('person_id').notNull(),
  typeId: uuid('type_id').notNull(),
  earnedOn: date('earned_on'),
  /** The last valid day; null means it never ends. */
  expiresOn: date('expires_on'),
  cardAttachmentId: uuid('card_attachment_id'),
  verifiedBy: uuid('verified_by'),
  verifiedAt: tstz('verified_at'),
  note: text('note'),
  warnedSoonAt: tstz('warned_soon_at'),
  warnedExpiredAt: tstz('warned_expired_at'),
  ...src(),
  version: version(),
  deletedAt: deletedAt(),
});

export const skills = crewSchema.table('skills', {
  ...base(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  coreItemId: uuid('core_item_id'),
  areaId: uuid('area_id'),
  pmProgramId: uuid('pm_program_id'),
  position: smallint('position').notNull().default(0),
  isSample: boolean('is_sample').notNull().default(false),
  version: version(),
  deletedAt: deletedAt(),
});

export const personSkills = crewSchema.table('person_skills', {
  ...base(),
  personId: uuid('person_id').notNull(),
  skillId: uuid('skill_id').notNull(),
  level: smallint('level').notNull(),
  setBy: uuid('set_by'),
  setAt: tstz('set_at').notNull().defaultNow(),
  importBatchId: uuid('import_batch_id'),
  isSample: boolean('is_sample').notNull().default(false),
});

export const requirements = crewSchema.table('requirements', {
  ...base(),
  targetType: text('target_type').notNull(),
  targetId: uuid('target_id').notNull(),
  certTypeId: uuid('cert_type_id'),
  skillId: uuid('skill_id'),
  minLevel: smallint('min_level'),
  createdBy: uuid('created_by'),
  isSample: boolean('is_sample').notNull().default(false),
});
