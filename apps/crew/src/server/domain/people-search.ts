/**
 * Find people by name or number (docs/crew/SPEC.md 6.1 `/search` and Ctrl K). Same match and the
 * same site scope as the People list: first, last and preferred name, Crew number and agency
 * number. Ended people show too, marked, so an old punch can still be traced. No private fields.
 */
import 'server-only';
import { scoped } from '@/server/db/scope';
import type { DomainContext } from './_shared';
import { listPeople } from './people';

/** The most people one search returns. */
export const PEOPLE_SEARCH_LIMIT = 20;

export interface PersonHitDto {
  readonly id: string;
  readonly name: string;
  readonly number: string;
  readonly kind: string;
  readonly status: string;
  readonly siteName: string | null;
  readonly agencyName: string | null;
}

export const findPeople = scoped(async function findPeople(
  ctx: DomainContext,
  query: string,
): Promise<PersonHitDto[]> {
  const q = query.trim();
  if (q.length === 0) return [];
  const list = await listPeople(ctx, { q, status: 'all', limit: PEOPLE_SEARCH_LIMIT });
  return list.items.map((item) => ({
    id: item.id,
    name: item.displayName,
    number: item.number,
    kind: item.kind,
    status: item.status,
    siteName: item.homeSiteName,
    agencyName: item.agencyName,
  }));
});
