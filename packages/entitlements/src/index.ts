/**
 * @kitstak/entitlements: per-module entitlements for KitStak orgs (BLUEPRINT.md §3,
 * docs/billing/CONTRACTS.md section 8): cached reads of core.entitlements, the one access rule
 * (`moduleAccess`), the background job rule (`jobMayRun`), manual grants, the full-row writer the
 * billing sync uses, the retention policy (`retention.ts`, ADR-022) and the dev allow-all switch. No gateway code lives here; `@kitstak/billing`
 * owns checkout, webhooks and sync.
 */
export { MODULES, isModule, type Module } from './modules';
export { entitlementsAllowAll, isDevAllowAll } from './dev';
export type { EntitlementsDb } from './db';
export {
  GRACE_DAYS,
  clearEntitlementsCache,
  disabledFeatures,
  getEntitlements,
  getEntitlementsFresh,
  getModuleAccess,
  moduleFlags,
  hasModule,
  isEntitled,
  moduleAccess,
  readBillingStamp,
  resetBillingStampProbe,
  type EntitlementSnapshot,
  type ModuleAccess,
  type ModuleEntitlement,
} from './read';
export { siblingLevel, siblingShows, siblingsLevel, type SiblingLevel, type SiblingUse } from './sibling';
export { jobAccess, jobMayRun, type JobAccess, type JobLog, type JobMayRunInput } from './jobs';
export { grantModule, releaseModule, revokeModule } from './grant';
export { setEntitlement, type EntitlementWrite } from './write';
export {
  DEFAULT_RECOVERY_DAYS,
  OPEN_PLAN_STATUSES,
  accessEndedAt,
  appRetention,
  getOrgRetention,
  resolveRetentionTerms,
  retentionReport,
  type AppRetention,
  type OrgRetention,
  type RetentionClockInput,
  type RetentionPolicyInput,
  type RetentionReportRow,
  type RetentionTerms,
} from './retention';
export {
  PLAN_READ_ONLY_CODE,
  PLAN_READ_ONLY_MESSAGE,
  createPlanGate,
  planLockedMessage,
  type PlanGate,
  type PlanGateOptions,
} from './plan-gate';
export {
  createModuleAccessReader,
  createModuleFlagsReader,
  createSiblingLevelReader,
  type ModuleAccessReaderOptions,
  type ModuleFlags,
  type ModuleFlagsReaderOptions,
  type SiblingLevelReaderOptions,
} from './app-readers';
