/**
 * The words on the Crew tile of the launcher (docs/crew/SPEC.md 8.7): people on site now and weeks to
 * approve. PURE, so the sentence is tested without a database.
 */
export interface CrewTileCounts {
  readonly onSiteNow: number;
  readonly weeksToApprove: number;
}

export const CREW_TILE_NAME = 'KitStak Crew';
/** Shown when the counts cannot be read: the tile still opens Crew. */
export const CREW_TILE_FALLBACK = 'People, shifts and the time clock';

function onSiteText(count: number): string {
  if (count <= 0) return 'Nobody on site now';
  return count === 1 ? '1 person on site now' : `${count} people on site now`;
}

function approveText(count: number): string {
  if (count <= 0) return 'no weeks to approve';
  return count === 1 ? '1 week to approve' : `${count} weeks to approve`;
}

/** "12 people on site now, 2 weeks to approve". The fallback words when there are no counts. */
export function crewTileTagline(counts: CrewTileCounts | null): string {
  if (!counts) return CREW_TILE_FALLBACK;
  return `${onSiteText(Math.trunc(counts.onSiteNow))}, ${approveText(Math.trunc(counts.weeksToApprove))}`;
}
