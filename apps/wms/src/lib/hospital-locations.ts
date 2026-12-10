/**
 * Hospital location designation (PURE, shared by the server and the location form).
 *
 * A hospital is where Report Issue sends problem or damaged picked stock. There is no hospital
 * flag on a location: a location is a hospital when its Location Group is named "Hospital" or its
 * code starts with HOSP. The location form shows this rule (F-93) so nobody has to guess it.
 */

/** Location Group name that designates hospital locations (case-insensitive). */
export const HOSPITAL_GROUP_NAME = 'Hospital';
/** Code prefix that designates hospital locations (case-insensitive). */
export const HOSPITAL_CODE_PREFIX = 'HOSP';

/** Helper text for the places a location is set up (location form, hospital page). */
export const HOSPITAL_RULE_TEXT = `A location is a hospital, where Report Issue sends problem or damaged stock, when its location group is "${HOSPITAL_GROUP_NAME}" or its code starts with ${HOSPITAL_CODE_PREFIX} (e.g. ${HOSPITAL_CODE_PREFIX}-01). A hospital is never offered as a packing station.`;

export interface HospitalCandidate {
  readonly code: string;
  readonly locationType: string | null;
  readonly groupName?: string | null;
  readonly isActive?: boolean;
}

/** How a location is designated a hospital, or null. Location Group wins over the code prefix. */
export function hospitalDesignation(
  l: Omit<HospitalCandidate, 'code' | 'locationType'> & {
    readonly code: string | null | undefined;
    readonly locationType?: string | null;
  },
): 'group' | 'code' | null {
  if ((l.groupName ?? '').trim().toLowerCase() === HOSPITAL_GROUP_NAME.toLowerCase()) return 'group';
  if ((l.code ?? '').trim().toUpperCase().startsWith(HOSPITAL_CODE_PREFIX)) return 'code';
  return null;
}

/** Is this location an explicitly designated hospital? (group "Hospital" or code HOSP*; never virtual / inactive). */
export function isHospitalLocation(l: HospitalCandidate): boolean {
  if (l.isActive === false || l.locationType === 'Virtual') return false;
  return hospitalDesignation(l) !== null;
}

/** Helper line under the location group field once the location being edited is a hospital. */
export function hospitalNotice(l: {
  readonly code: string | null | undefined;
  readonly groupName?: string | null;
}): string | null {
  const by = hospitalDesignation(l);
  if (!by) return null;
  return by === 'group'
    ? `Hospital location (location group "${HOSPITAL_GROUP_NAME}"). Report Issue sends problem stock here, and it is never a packing station.`
    : `Hospital location (code starts with ${HOSPITAL_CODE_PREFIX}). Report Issue sends problem stock here, and it is never a packing station.`;
}
