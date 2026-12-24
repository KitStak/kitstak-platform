/**
 * @kitstak/pulse-bridge: how Portal, CRM, WMS and Projects read KitStak Pulse through the
 * shared database.
 *
 *   Reads    getOrgSummary · getOverheadSummary · getJobsForRecord · getJobSummaries · getClientProfit · getClientRecords ·
 *            listJobsNeedingAttention · getAttentionCount · getSetupSignals
 *   Access   resolvePulseAccess (the one rule for "who is this person in Pulse")
 *   Crew     listLaborClasses · getLoadedRate · getTargetPace · listFloorJobs · getIndirectShare (docs/crew/SPEC.md 8.2)
 *   Events   emitBridgeEvent (a record changed, Pulse should refresh it)
 *   Ledger   getReadyToBill · getEarnedBilled · getCloseReadiness · getRepeatingCostMonths · lockMonthForLedger ·
 *            reopenMonthForLedger (docs/ledger/SPEC.md 9.4)
 *   Links    pulseUrls(base) (deep link builders, also at `@kitstak/pulse-bridge/urls`)
 *
 * Every call takes the host app's Drizzle executor. Reads never throw: they answer
 * `{ available: false, reason }` when the pulse schema is missing or the person has no Pulse
 * role, and they hide money on the server for people who may not see it. Checking that the
 * organization is licensed for the `pulse` module is the caller's job (see each app).
 */
export {
  pulseAvailability,
  resetAvailabilityCache,
  rowsOf,
  type BridgeExecutor,
  type PulseAvailability,
} from './executor';
export {
  resolvePulseAccess,
  resolveAccess,
  pulseRoleFromWmsUser,
  pulseRoleFromOrgRole,
  parseOrgRole,
  isPulseRole,
  type AccessInputs,
  type OrgRole,
} from './access';
export {
  getOrgSummary,
  getOverheadSummary,
  getJobsForRecord,
  getJobSummaries,
  getClientProfit,
  getClientRecords,
  listJobsNeedingAttention,
  getAttentionCount,
  getSetupSignals,
  lastDays,
  thisMonth,
  type PulseClientRecords,
} from './read';
export { emitBridgeEvent } from './events';
export {
  getIndirectShare,
  getLoadedRate,
  getTargetPace,
  listFloorJobs,
  listLaborClasses,
  type PulseFloorJob,
  type PulseIndirectShare,
  type PulseLaborClassRef,
  type PulseLoadedRate,
  type PulseTargetPace,
} from './crew';
export { pulseUrls, type PulseUrls, type NewJobFromDeal } from './urls';
export {
  canTagProgramJob,
  getReadyToBill,
  getEarnedBilled,
  getCloseReadiness,
  getRepeatingCostMonths,
  lockMonthForLedger,
  reopenMonthForLedger,
  type PulseReadyToBillRow,
  type PulseEarnedBilledRow,
  type PulseCloseReadiness,
  type PulseRepeatMonth,
  type PulseLockResult,
} from './ledger';
export { formatCents, formatMarginBp, formatQuantity, statusTone, type PulseTone } from './format';
export * from './types';
