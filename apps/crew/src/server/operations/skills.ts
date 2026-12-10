/** Certifications and skills (docs/crew/SPEC.md 4.10, 6.1 `/skills`, the person Skills tab). Shared by the screens and the agent endpoint. */
import 'server-only';
import { z } from 'zod';
import {
  addRequirement,
  archiveCertType,
  archiveSkill,
  removeCard,
  removeCertification,
  removeRequirement,
  saveCertification,
  saveCertType,
  saveSkill,
  setSkillLevel,
  setSkillLevels,
  snoozeEnding,
} from '@/server/domain/skills';
import { SKILL_KINDS } from '@/lib/certs';
import { operation } from './_operation';

const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().nullable().optional();
const level = z.number().int().min(0).max(3);

export const saveCertTypeOperation = operation(
  z.object({
    id: id.nullable().optional(),
    code: z.string().max(20),
    name: z.string().max(60),
    validMonths: z.number().int().min(1).max(240).nullable().optional(),
    warnDays: z.number().int().min(0).max(365).nullable().optional(),
    cardRequired: z.boolean().optional(),
    version,
  }),
  (data, ctx) => saveCertType(ctx, data),
);
export const archiveCertTypeOperation = operation(z.object({ typeId: id }), (data, ctx) =>
  archiveCertType(ctx, data.typeId),
);
export const saveSkillOperation = operation(
  z.object({
    id: id.nullable().optional(),
    kind: z.enum(SKILL_KINDS),
    name: z.string().max(80),
    areaId: id.nullable().optional(),
    version,
  }),
  (data, ctx) => saveSkill(ctx, data),
);
export const archiveSkillOperation = operation(z.object({ skillId: id }), (data, ctx) =>
  archiveSkill(ctx, data.skillId),
);
export const saveCertificationOperation = operation(
  z.object({
    id: id.nullable().optional(),
    personId: id,
    typeId: id,
    earnedOn: isoDate.nullable().optional(),
    expiresOn: isoDate.nullable().optional(),
    autoEnd: z.boolean().optional(),
    note: z.string().max(500).nullable().optional(),
    version,
  }),
  (data, ctx) =>
    saveCertification(ctx, { ...data, expiresOn: data.autoEnd ? undefined : (data.expiresOn ?? null) }),
);
export const removeCertificationOperation = operation(z.object({ certId: id }), (data, ctx) =>
  removeCertification(ctx, data.certId),
);
export const removeCardOperation = operation(z.object({ certId: id }), (data, ctx) =>
  removeCard(ctx, data.certId),
);
export const setSkillLevelOperation = operation(
  z.object({ personId: id, skillId: id, level: level.nullable() }),
  (data, ctx) => setSkillLevel(ctx, data),
);
export const setSkillLevelsOperation = operation(
  z.object({ personIds: z.array(id).min(1).max(500), skillId: id, level: level.nullable() }),
  (data, ctx) => setSkillLevels(ctx, data),
);
export const addRequirementOperation = operation(
  z.object({
    targetType: z.enum(['area', 'shift_template', 'shift']),
    targetId: id,
    certTypeId: id.nullable().optional(),
    skillId: id.nullable().optional(),
    minLevel: level.nullable().optional(),
  }),
  (data, ctx) => addRequirement(ctx, data),
);
export const removeRequirementOperation = operation(z.object({ requirementId: id }), (data, ctx) =>
  removeRequirement(ctx, data.requirementId),
);
export const snoozeEndingOperation = operation(
  z.object({ certIds: z.array(id).min(1).max(500) }),
  (data, ctx) => snoozeEnding(ctx, data.certIds),
);
