/** The people operations that both the screens and the agent endpoint run (see `_operation.ts`). */
import 'server-only';
import { z } from 'zod';
import { createPerson, updatePerson } from '@/server/domain/people';
import { LANGUAGES, PAY_TYPES, PERSON_KINDS, PERSON_STATUSES } from '@/lib/csv/people';
import { MAX_ANNUAL_SALARY_CENTS } from '@/lib/money';
import { operation } from './_operation';

const text = (max: number) => z.string().trim().max(max).nullable().optional();
const id = z.string().uuid();
const optionalId = id.nullable().optional();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-03.')
  .nullable()
  .optional()
  .or(z.literal(''));

export const personSchema = z.object({
  departmentCode: text(64),
  previousDepartmentCode: text(64),
  number: text(40),
  firstName: z.string().trim().min(1, 'Type a first name.').max(80),
  lastName: z.string().trim().min(1, 'Type a last name.').max(80),
  preferredName: text(80),
  kind: z.enum(PERSON_KINDS),
  status: z.enum(PERSON_STATUSES),
  homeSiteId: optionalId,
  usualAreaId: optionalId,
  laborClassId: optionalId,
  leadPersonId: optionalId,
  agencyVendorId: optionalId,
  agencyRef: text(80),
  startDate: date,
  endDate: date,
  language: z.enum(LANGUAGES),
  email: text(254),
  phone: text(40),
  notes: text(2000),
  userId: optionalId,
  notifyEmail: z.boolean().optional(),
  badge: text(120),
});

export const privateSchema = z.object({
  emergencyName: text(120),
  emergencyPhone: text(40),
  emergencyRelation: text(80),
  privateNotes: text(2000),
});

const paySchema = z.object({
  payType: z.enum(PAY_TYPES).optional(),
  overtimeExempt: z.boolean().optional(),
  wageCents: z.number().int().min(0).max(1_000_000).nullable().optional(),
  annualSalaryCents: z.number().int().min(0).max(MAX_ANNUAL_SALARY_CENTS).nullable().optional(),
});

export const createPersonOperation = operation(
  z.object({ person: personSchema, private: privateSchema.optional(), pay: paySchema.optional() }),
  (data, ctx) =>
    createPerson(
      ctx,
      {
        ...data.person,
        startDate: data.person.startDate || null,
        endDate: data.person.endDate || null,
        badge: data.person.badge || undefined,
      },
      { private: data.private, pay: data.pay },
    ),
);

export const updatePersonOperation = operation(
  z.object({
    personId: id,
    version: z.number().int().min(1),
    person: personSchema.omit({ badge: true }),
    private: privateSchema.optional(),
  }),
  (data, ctx) =>
    updatePerson(
      ctx,
      data.personId,
      data.version,
      { ...data.person, startDate: data.person.startDate || null, endDate: data.person.endDate || null },
      { private: data.private },
    ),
);
