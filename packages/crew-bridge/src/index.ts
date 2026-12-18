/**
 * @kitstak/crew-bridge (docs/crew/SPEC.md section 8.1): the shared database bridge into KitStak
 * Crew for Pulse, Ledger, WMS, Projects and Portal. Raw SQL over the host's Drizzle executor.
 * Reads never throw and answer "not available" (empty, null or role none) when Crew is absent.
 *
 * Phase 0 shipped availability, access and onboarding signals; Phase 1 the people reads
 * `countBillablePeople` and `getPeopleForWmsUsers`. Phase 8 adds the hours and floor reads of 8.1:
 * `listApprovedHours`, `getSuggestedJobHours`, `getAgencyHours`, `getWhoIsOnSite`, `getClearances` and
 * `getTimeOff`. Those answer `{ available: true, rows }` or `{ available: false, reason }`.
 */
export {
  crewAvailability,
  resetAvailabilityCache,
  tableExists,
  AVAILABILITY_TTL_MS,
  type BridgeExecutor,
  type CrewAvailability,
} from './executor';
export {
  canApproveHours,
  canSeePay,
  canSeePrivate,
  crewRoleAtLeast,
  crewRoleFromOrgRole,
  isCrewRole,
  isDefaultMemberRole,
  parseOrgRole,
  crewAtSite,
  crewForAction,
  projectCrewAccess,
  resolveCrewAccess,
  resolveRole,
  seesEverySite,
  seesSite,
  type RoleInputs,
} from './access';
export { getSetupSignals } from './signals';
export { countBillablePeople, getPeopleForWmsUsers } from './people';
export {
  getAgencyHours,
  lastAgencyApprovalDay,
  getSuggestedJobHours,
  listApprovedHours,
  MAX_HOURS_RANGE_DAYS,
} from './hours';
export { certStatusOn, getClearances, getTimeOff, getWhoIsOnSite } from './floor';
export { getPortalSummary, WAITING_WEEKS_BACK } from './portal';
export { getClassWages, markWagesSentToPulse, type CrewClassWage, type CrewClassWages } from './wages';
export { divRoundInt, hours100Text, minutesToHours100 } from './shared';
export { crewUrls, type CrewUrls } from './urls';
export * from './types';
