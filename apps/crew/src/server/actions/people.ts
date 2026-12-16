'use server';
/** People actions (docs/crew/SPEC.md 6.1 `/people`, `/people/new`, `/people/[id]`). The domain checks every right. */
import { z } from 'zod';
import {
  bulkUpdatePeople,
  issuePinSlips,
  removePerson,
  removeWage,
  setBadge,
  setPersonPay,
  setPersonPrivate,
  setWage,
} from '@/server/domain/people';
import { PAY_TYPES, PERSON_STATUSES } from '@/lib/csv/people';
import { MAX_ANNUAL_SALARY_CENTS } from '@/lib/money';
import { createPersonOperation, privateSchema, updatePersonOperation } from '@/server/operations/people';
import { findPeople } from '@/server/domain/people-search';
import { createMyPerson, linkMeToPerson } from '@/server/domain/link-me';
import { runAction } from './_action';

const text = (max: number) => z.string().trim().max(max).nullable().optional();
const id = z.string().uuid();

export async function createPersonAction(input: z.input<typeof createPersonOperation.schema>) {
  return runAction(createPersonOperation.schema, input, createPersonOperation.run, {
    permission: 'person:manage',
  });
}

export async function updatePersonAction(input: z.input<typeof updatePersonOperation.schema>) {
  return runAction(updatePersonOperation.schema, input, updatePersonOperation.run, {
    permission: 'person:manage',
  });
}

const privateOnlySchema = z.object({ personId: id, private: privateSchema });
export async function setPersonPrivateAction(input: z.input<typeof privateOnlySchema>) {
  return runAction(
    privateOnlySchema,
    input,
    (data, ctx) => setPersonPrivate(ctx, data.personId, data.private),
    { permission: 'person:manage' },
  );
}

const payOnlySchema = z.object({
  personId: id,
  payType: z.enum(PAY_TYPES).optional(),
  overtimeExempt: z.boolean().optional(),
});
export async function setPersonPayAction(input: z.input<typeof payOnlySchema>) {
  return runAction(
    payOnlySchema,
    input,
    (data, ctx) =>
      setPersonPay(ctx, data.personId, { payType: data.payType, overtimeExempt: data.overtimeExempt }),
    { permission: 'pay:manage' },
  );
}

const wageSchema = z
  .object({
    personId: id,
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    wageCents: z.number().int().min(0).max(1_000_000).optional(),
    annualSalaryCents: z.number().int().min(0).max(MAX_ANNUAL_SALARY_CENTS).optional(),
    note: text(200),
  })
  .refine((v) => (v.wageCents === undefined) !== (v.annualSalaryCents === undefined), {
    message: 'Give a wage per hour or a salary per year.',
    path: ['wageCents'],
  });
export async function setWageAction(input: z.input<typeof wageSchema>) {
  return runAction(wageSchema, input, (data, ctx) => setWage(ctx, data.personId, data), {
    permission: 'pay:manage',
  });
}

const removeWageSchema = z.object({ personId: id, wageId: id });
export async function removeWageAction(input: z.input<typeof removeWageSchema>) {
  return runAction(removeWageSchema, input, (data, ctx) => removeWage(ctx, data.personId, data.wageId), {
    permission: 'pay:manage',
  });
}

const idsSchema = z.object({ personIds: z.array(id).min(1).max(500) });

/** New starting PINs, shown once for the print view. Not revalidated: the page keeps showing the slips. */
export async function issuePinSlipsAction(input: z.input<typeof idsSchema>) {
  return runAction(idsSchema, input, (data, ctx) => issuePinSlips(ctx, data.personIds), {
    permission: 'person:manage',
    revalidate: false,
  });
}

const badgeSchema = z.object({ personId: id, badge: z.string().trim().max(120).nullable() });
export async function setBadgeAction(input: z.input<typeof badgeSchema>) {
  return runAction(badgeSchema, input, (data, ctx) => setBadge(ctx, data.personId, data.badge || null), {
    permission: 'person:manage',
  });
}

const removeSchema = z.object({ personId: id });
export async function removePersonAction(input: z.input<typeof removeSchema>) {
  return runAction(removeSchema, input, (data, ctx) => removePerson(ctx, data.personId), {
    permission: 'person:manage',
  });
}

const bulkSchema = z.object({
  personIds: z.array(id).min(1).max(500),
  patch: z.object({
    homeSiteId: id.optional(),
    leadPersonId: id.nullable().optional(),
    status: z.enum(PERSON_STATUSES).optional(),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
  }),
});
export async function bulkUpdatePeopleAction(input: z.input<typeof bulkSchema>) {
  return runAction(bulkSchema, input, (data, ctx) => bulkUpdatePeople(ctx, data.personIds, data.patch), {
    permission: 'person:manage',
  });
}

const findSchema = z.object({ q: z.string().trim().max(80) });
/** Ctrl K: people by name or number. A lookup, so it works while the plan is view only. */
export async function findPeopleAction(input: z.input<typeof findSchema>) {
  return runAction(findSchema, input, (data, ctx) => findPeople(ctx, data.q), {
    permission: 'crew:read',
    read: true,
    revalidate: false,
  });
}

const linkMeSchema = z.object({ personId: id });
const createMeSchema = z.object({
  firstName: z.string().trim().min(1, 'Type a first name.').max(80),
  lastName: z.string().trim().min(1, 'Type a last name.').max(80),
  email: z.string().trim().max(200).nullable().optional(),
});

/** `/me`: an owner, admin or supervisor links their own login to a person they manage. */
export async function linkMeToPersonAction(input: z.input<typeof linkMeSchema>) {
  return runAction(linkMeSchema, input, (data, ctx) => linkMeToPerson(ctx, data.personId), {
    permission: 'person:manage',
  });
}

/** `/me`: an owner, admin or supervisor makes a person for their own login. */
export async function createMyPersonAction(input: z.input<typeof createMeSchema>) {
  return runAction(
    createMeSchema,
    input,
    (data, ctx) =>
      createMyPerson(ctx, { firstName: data.firstName, lastName: data.lastName, email: data.email || null }),
    { permission: 'person:manage' },
  );
}
