/**
 * People for a platform API token. What it reads is a list of fields written out here, not the person
 * page's: no pay, no contact or private details, no notes, no PIN or badge state, no activity. What it
 * writes is the person form without pay, private details, badge, login, notes and the email switch. An edit is a patch:
 * the form's own save clears what is left out, so the rest is filled in from what Crew has.
 */
import 'server-only';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import { getPerson, listPeople, type PersonDetail } from '@/server/domain/people';
import type { PersonListItemDto } from '@/server/domain/people-dto';
import { conflict, DomainError } from '@/server/errors';
import {
  PERSON_KINDS,
  PERSON_STATUSES,
  type Language,
  type PersonKind,
  type PersonStatus,
} from '@/lib/csv/people';
import { operation } from '@/server/operations/_operation';
import { createPersonOperation, personSchema, updatePersonOperation } from '@/server/operations/people';

/** People one `*_many` call may write: all of them or none. */
export const MAX_PEOPLE = 50;
const MAX_LIST = 1000;
/** Enough to find one person among all of them (the most the list reads). */
const ALL = 5000;

/* ---------------------------------------------------------------- reads */

const listItem = (person: PersonListItemDto) => ({
  id: person.id,
  number: person.number,
  firstName: person.firstName,
  lastName: person.lastName,
  preferredName: person.preferredName,
  kind: person.kind,
  status: person.status,
  homeSiteId: person.homeSiteId,
  homeSiteName: person.homeSiteName,
  usualAreaId: person.usualAreaId,
  usualAreaName: person.usualAreaName,
  laborClassId: person.laborClassId,
  laborClassName: person.laborClassName,
  leadPersonId: person.leadPersonId,
  leadName: person.leadName,
  agencyVendorId: person.agencyVendorId,
  agencyName: person.agencyName,
  startDate: person.startDate,
  endDate: person.endDate,
});

const detail = ({ person }: PersonDetail) => ({
  id: person.id,
  version: person.version,
  number: person.number,
  firstName: person.firstName,
  lastName: person.lastName,
  preferredName: person.preferredName,
  kind: person.kind,
  status: person.status,
  homeSiteId: person.homeSiteId,
  homeSiteName: person.homeSiteName,
  usualAreaId: person.usualAreaId,
  usualAreaName: person.usualAreaName,
  laborClassId: person.laborClassId,
  laborClassName: person.laborClassName,
  leadPersonId: person.leadPersonId,
  leadName: person.leadName,
  agencyVendorId: person.agencyVendorId,
  agencyName: person.agencyName,
  agencyRef: person.agencyRef,
  startDate: person.startDate,
  endDate: person.endDate,
  language: person.language,
  source: person.source,
});

const id = z.string().uuid();

export const peopleList = operation(
  z.object({
    q: z.string().max(120).optional(),
    /** Exactly this employee number. `q` also finds numbers that contain it. */
    number: z.string().trim().min(1).max(40).optional(),
    siteId: id.optional(),
    kind: z.enum(PERSON_KINDS).optional(),
    status: z.enum([...PERSON_STATUSES, 'current', 'all']).optional(),
    agencyId: id.optional(),
    laborClassId: id.optional(),
    limit: z.number().int().min(1).max(MAX_LIST).optional(),
  }),
  async ({ number, ...data }, ctx) => {
    if (number === undefined)
      return (await listPeople(ctx, { ...data, limit: data.limit ?? MAX_LIST })).items.map(listItem);
    const found = (await listPeople(ctx, { ...data, q: number, limit: ALL })).items;
    return found.filter((person) => person.number.toLowerCase() === number.toLowerCase()).map(listItem);
  },
);

export const peopleGet = operation(z.object({ personId: id }), async (data, ctx) =>
  detail(await getPerson(ctx, data.personId)),
);

/* ---------------------------------------------------------------- writes */

export const NO_PAY = 'An API token cannot set pay. Do that in Crew.';
export const NO_PRIVATE = 'An API token cannot set emergency contacts or private notes. Do that in Crew.';
export const NO_SIGN_IN = 'An API token cannot set a badge or link a login. Do that in Crew.';
export const NO_NOTES =
  'An API token cannot set the notes of a person, or whether they get email. Do that in Crew.';

const newPerson = createPersonOperation.schema.extend({ sameNameOk: z.boolean().optional() });

export function refuseNewPerson(data: z.output<typeof newPerson>): string | null {
  if (data.pay !== undefined) return NO_PAY;
  if (data.private !== undefined) return NO_PRIVATE;
  if (data.person.badge !== undefined || data.person.userId !== undefined) return NO_SIGN_IN;
  return data.person.notes !== undefined || data.person.notifyEmail !== undefined ? NO_NOTES : null;
}

const sameName = (
  a: { firstName: string; lastName: string },
  b: { firstName: string; lastName: string },
): boolean =>
  a.firstName.trim().toLowerCase() === b.firstName.trim().toLowerCase() &&
  a.lastName.trim().toLowerCase() === b.lastName.trim().toLowerCase();

/** A script that runs twice must not add everyone twice: a name that is there needs a yes. */
export const createOnePerson = operation(newPerson, async ({ sameNameOk, ...data }, ctx) => {
  if (!sameNameOk) {
    const found = (await listPeople(ctx, { q: data.person.lastName, status: 'all', limit: ALL })).items.find(
      (person) => sameName(person, data.person),
    );
    if (found)
      throw conflict(
        `${found.firstName} ${found.lastName} (${found.number}) is already in Crew. To add another person with that name, send sameNameOk.`,
      );
  }
  return createPersonOperation.run(data, ctx);
});

const patchSchema = personSchema
  .omit({ badge: true, userId: true, notes: true, notifyEmail: true })
  .partial();

export const updateOnePerson = operation(
  z.object({ personId: id, version: z.number().int().min(1), patch: patchSchema }),
  async ({ personId, version, patch }, ctx) => {
    const { person } = await getPerson(ctx, personId);
    await updatePersonOperation.run(
      {
        personId,
        version,
        person: {
          number: person.number,
          firstName: person.firstName,
          lastName: person.lastName,
          preferredName: person.preferredName,
          kind: person.kind as PersonKind,
          status: person.status as PersonStatus,
          homeSiteId: person.homeSiteId,
          usualAreaId: person.usualAreaId,
          laborClassId: person.laborClassId,
          leadPersonId: person.leadPersonId,
          agencyVendorId: person.agencyVendorId,
          agencyRef: person.agencyRef,
          startDate: person.startDate,
          endDate: person.endDate,
          language: person.language as Language,
          notifyEmail: person.notifyEmail,
          // Email, phone, notes and the login are kept by the save itself when they are not sent.
          ...patch,
        },
      },
      ctx,
    );
    return detail(await getPerson(ctx, personId));
  },
);

/** One after another, in the write's one transaction: all of them or none. */
async function eachPerson<D, T>(
  people: readonly D[],
  run: (data: D, ctx: DomainContext) => Promise<T>,
  ctx: DomainContext,
): Promise<T[]> {
  const saved: T[] = [];
  for (const [index, person] of people.entries()) {
    try {
      saved.push(await run(person, ctx));
    } catch (error: unknown) {
      throw error instanceof DomainError
        ? new DomainError(
            error.code,
            `Person ${index + 1}: ${error.message}`,
            error.fields && { ...error.fields },
          )
        : error;
    }
  }
  return saved;
}

export const createManyPeople = operation(
  z.object({ people: z.array(newPerson).min(1).max(MAX_PEOPLE) }),
  (data, ctx) => eachPerson(data.people, createOnePerson.run, ctx),
);
export const updateManyPeople = operation(
  z.object({ people: z.array(updateOnePerson.schema).min(1).max(MAX_PEOPLE) }),
  (data, ctx) => eachPerson(data.people, updateOnePerson.run, ctx),
);
