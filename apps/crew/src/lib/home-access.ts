/**
 * What Home shows of a site, by the reader's role (DYN-14). Pure: the Home read (`readHome`) asks
 * these before it queries, and the page draws only the tiles they return, so a figure a role does
 * not include is never read and never sent.
 */
import { crewAtSite, type CrewAccess } from '@kitstak/crew-bridge';
import { crewAllows } from '@kitstak/crew-bridge/authorize';

/**
 * Whether this reader gets the time cards of a site (docs/crew/SPEC.md 3.2, "Punches and time
 * cards"): a lead for their crew, and anyone who approves hours or fixes punches there. The
 * timesheet (`readTimesheet`) lists a site by the same rule, so "Hours this week" on Home follows
 * the Time page: a viewer gets neither.
 */
export function seesSiteHours(
  reader: { readonly orgId: string; readonly userId: string },
  access: CrewAccess,
  siteId: string,
): boolean {
  const atSite = crewAtSite(access, siteId);
  return (
    atSite.role === 'lead' ||
    crewAllows(reader, atSite, 'hours:approve') ||
    crewAllows(reader, atSite, 'punch:edit')
  );
}

export const HOME_SITE_TILES = ['onSite', 'notHereYet', 'hours'] as const;
export type HomeSiteTile = (typeof HOME_SITE_TILES)[number];

/** The tiles of one site card. The head counts are the Today board; the hours need the time cards. */
export function homeSiteTiles(site: { readonly seesHours: boolean }): readonly HomeSiteTile[] {
  return HOME_SITE_TILES.filter((tile) => tile !== 'hours' || site.seesHours);
}
