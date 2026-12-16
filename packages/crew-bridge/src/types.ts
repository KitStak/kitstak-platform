/** Plain JSON DTOs of the Crew bridge (docs/crew/SPEC.md section 8.1). No pay, private or attendance fields. */

/** Crew roles, most to least powerful (SPEC 3.1). `none` still gets the phone clock and /me for a linked person. */
export const CREW_ROLES = ['owner', 'admin', 'payroll', 'supervisor', 'lead', 'viewer', 'none'] as const;
export type CrewRole = (typeof CREW_ROLES)[number];

/** Roles an admin may pick as the default for plain members (`crew.settings.default_member_role`). */
export const DEFAULT_MEMBER_ROLES = ['supervisor', 'lead', 'viewer', 'none'] as const;
export type DefaultMemberRole = (typeof DEFAULT_MEMBER_ROLES)[number];

/**
 * Better Auth org roles (core.member.role) that open Crew. `warehouse` ("Warehouse only") is floor
 * staff who sign in to the WMS and Crew only and use no seat (`WAREHOUSE_ONLY_ROLE` in
 * @kitstak/auth). `billing` is not here: a person who only manages billing has no Crew.
 */
export const ORG_ROLES = ['owner', 'admin', 'member', 'warehouse', 'viewer', 'guest'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/** Who is reading: a person in a workspace. */
export interface CrewReader {
  readonly orgId: string;
  readonly userId: string;
}

export interface CrewAccess {
  /** Core rows for re-evaluating a different action. Only assignments authorize the current range. */
  readonly siteGrants?: readonly import('@kitstak/permissions/types').RoleAssignment[];
  /** Where this range has a separate grant that does not require the lead relationship. */
  readonly independentSites?: readonly string[];
  readonly assignments?: readonly import('@kitstak/permissions/types').RoleAssignment[];
  readonly role: CrewRole;
  /** Sites the current action covers. `null` = all sites. */
  readonly siteIds: readonly string[] | null;
  /** Pay type, wages and payroll exports (owner, admin, payroll). */
  readonly canSeePay: boolean;
  /** Emergency contact, home address and phone (supervisor and up). */
  readonly canSeePrivate: boolean;
  /** Which rule decided the role: an explicit `crew.member_roles` row or the org role. */
  readonly source: 'explicit' | 'org';
  /** The live Crew person linked to this user, or null. Being linked never grants a role. */
  readonly linkedPersonId: string | null;
}

/** The answer for a reader Crew does not know (no schema, not a member, any error). */
export const NO_CREW_ACCESS: CrewAccess = {
  role: 'none',
  siteIds: null,
  canSeePay: false,
  canSeePrivate: false,
  source: 'org',
  linkedPersonId: null,
};

/** The onboarding steps Crew adds (SPEC section 9), in order. */
export const CREW_SETUP_STEPS = [
  'crew_people',
  'crew_schedule',
  'crew_kiosk',
  'crew_approve',
  'crew_connect',
] as const;
export type CrewSetupStep = (typeof CREW_SETUP_STEPS)[number];

/** Done flags per step. `crew_connect` is null when Pulse is not in this database (the step is not offered). */
export interface CrewSetupSignals {
  readonly crew_people: boolean;
  readonly crew_schedule: boolean;
  readonly crew_kiosk: boolean;
  readonly crew_approve: boolean;
  readonly crew_connect: boolean | null;
}

/**
 * A Crew person as a sibling app's server work sees them (SPEC 8.1 system reads): names, numbers
 * and site only. Never pay, private details or attendance.
 */
export interface CrewPersonRef {
  readonly personId: string;
  readonly number: string;
  readonly name: string;
  readonly kind: 'employee' | 'temp' | 'seasonal';
  readonly status: 'active' | 'on_leave' | 'ended';
  readonly siteId: string;
  readonly siteName: string;
  readonly wmsUserId: string | null;
}

/* Phase 8 reads (SPEC 8.1) ------------------------------------------------------------------- */

/** Why a read has nothing to say. `not_installed`: no `crew` schema here (or not this phase's tables). */
export type CrewUnavailableReason = 'not_installed' | 'bad_input' | 'failed';

export interface CrewUnavailable {
  readonly available: false;
  readonly reason: CrewUnavailableReason;
}

/** The answer of every Phase 8 read: rows when Crew is here, or why not. Never throws. */
export type CrewRows<T> = { readonly available: true; readonly rows: readonly T[] } | CrewUnavailable;

/**
 * One person's approved hours on one work day (SPEC 8.1 `listApprovedHours`). Hours are hundredths
 * converted once per bucket ("8.50"), the same numbers as the timesheet and the payroll file. The labor
 * class is the person's class; `pulseLaborClassId` is set when that class mirrors a Pulse class.
 */
export interface CrewApprovedHoursRow {
  readonly personId: string;
  readonly number: string;
  readonly name: string;
  readonly siteId: string;
  readonly siteCode: string;
  readonly pulseSiteId: string | null;
  readonly weekStart: string;
  readonly workDate: string;
  readonly laborClassId: string | null;
  readonly laborClassCode: string | null;
  readonly pulseLaborClassId: string | null;
  readonly regularHours: string;
  readonly overtimeHours: string;
  readonly doubleTimeHours: string;
  /** regular + overtime + double time, each converted once, then added. */
  readonly totalHours: string;
  readonly approvedAt: string;
  /**
   * Paid minutes of the day's time segments (work and paid breaks), on a job or not. The base for a
   * reader that shares the approved hours out over jobs. 0 when the day has no segments.
   */
  readonly segmentMinutes: number;
  /**
   * Paid segment minutes per Pulse job the person clocked onto that day (SPEC 8.2). The job id is what
   * the time clock stored and is not checked here: a reader keeps only ids of its own jobs.
   */
  readonly jobMinutes: readonly CrewJobMinutes[];
}

/** Paid segment minutes on one Pulse job, for one person and day. */
export interface CrewJobMinutes {
  readonly pulseJobId: string;
  readonly minutes: number;
}

/** A site week's approval state inside the asked range: a reader drops rows of a week that is no longer approved. */
export interface CrewWeekState {
  readonly siteId: string;
  readonly pulseSiteId: string | null;
  readonly weekStart: string;
  readonly status: 'approved' | 'reopened';
  readonly at: string;
}

export type CrewApprovedHours =
  | {
      readonly available: true;
      readonly rows: readonly CrewApprovedHoursRow[];
      readonly weeks: readonly CrewWeekState[];
    }
  | CrewUnavailable;

/** Labor hours per Pulse job and class for a day, from the time clock (SPEC 8.2 flow out 2). */
export interface CrewSuggestedJobHours {
  readonly pulseJobId: string;
  readonly pulseLaborClassId: string | null;
  /** "46.50": closed work today plus work still going on now. */
  readonly laborHours: string;
  readonly people: number;
  /** People still clocked in on this job right now (their hours keep growing). */
  readonly stillWorking: number;
}

/** A person clocked in right now (SPEC 8.1 `getWhoIsOnSite`). */
export interface CrewOnSitePerson {
  readonly personId: string;
  readonly number: string;
  readonly name: string;
  readonly kind: 'employee' | 'temp' | 'seasonal';
  readonly siteId: string;
  readonly siteName: string;
  readonly wmsWarehouseId: string | null;
  readonly areaId: string | null;
  readonly areaName: string | null;
  readonly pulseJobId: string | null;
  /** When the current run started (clock in, or the last switch or break end). */
  readonly since: string;
  readonly onBreak: boolean;
  readonly wmsUserId: string | null;
}

export type CrewCertStatus = 'good' | 'ending_soon' | 'expired';

/** What one person is cleared for on a date (SPEC 8.1 `getClearances`). The card that lasts longest counts. */
export interface CrewClearance {
  readonly personId: string;
  readonly number: string;
  readonly name: string;
  readonly wmsUserId: string | null;
  readonly certs: readonly {
    readonly code: string;
    readonly name: string;
    readonly status: CrewCertStatus;
    readonly expiresOn: string | null;
  }[];
  readonly skills: readonly { readonly name: string; readonly kind: string; readonly level: number }[];
}

/** Approved hours of one agency for one week (SPEC 8.6). */
export interface CrewAgencyHours {
  readonly vendorId: string;
  readonly vendorName: string;
  readonly weekStart: string;
  readonly hours: string;
  readonly people: readonly {
    readonly personId: string;
    readonly number: string;
    readonly name: string;
    readonly agencyRef: string | null;
    readonly hours: string;
  }[];
  /** Site weeks of this agency's people that are not approved yet (their hours are not counted). */
  readonly weeksWaiting: number;
}

/** One approved day out (SPEC 8.1 `getTimeOff`): no type and no reason. */
export interface CrewTimeOffDay {
  readonly personId: string;
  readonly userId: string | null;
  readonly date: string;
  /** False for part of a day. */
  readonly fullDay: boolean;
}

/** The Crew tile on the Portal launcher (SPEC 8.7): counts only. */
export interface CrewPortalSummary {
  /** People clocked in right now, at every site. */
  readonly onSiteNow: number;
  /** Site weeks that have ended and are not approved yet (last 8 weeks). */
  readonly weeksToApprove: number;
}
