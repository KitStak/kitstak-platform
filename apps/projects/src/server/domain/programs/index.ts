/**
 * Program domain barrel (docs/programs/SPEC.md 4.2). Server only.
 */
export { requireProgram, programCapabilities, assertMoney, seesMoneyFor, type ProgramAccess } from './access';
export { getOrgCalendar, updateOrgCalendar, programCalendar, programCalendarDTO } from './calendar';
export {
  listPrograms,
  getProgramDetail,
  createProgram,
  updateProgram,
  setProgramStatus,
  archiveProgram,
  restoreProgram,
  deleteProgram,
  copyProgram,
  takenKeys,
  takenKeysWithNames,
  type CreateProgramResult,
} from './programs';
export { getProgramSettings, updateProgramSettings } from './settings';
export {
  listVariants,
  listAttributes,
  createVariants,
  updateVariant,
  reorderVariants,
  retireVariant,
  restoreVariant,
  deleteVariant,
  linkVariantKit,
  saveAttributes,
} from './variants';
export {
  listCardVersions,
  getCardVersion,
  createDraftVersion,
  updateDraftVersion,
  previewVersion,
  publishVersion,
  unpublishVersion,
  deleteVersion,
  setVariantRate,
  requestReview,
  sendBack,
} from './price-cards';
export { listOneTimeCharges, addOneTimeCharge, updateOneTimeCharge, deleteOneTimeCharge } from './one-time';
export {
  listBuilds,
  getBuild,
  createBuild,
  createBuilds,
  updateBuild,
  moveBuild,
  splitBuild,
  splitBuilds,
  undoSplitBuilds,
  finishBuild,
  closeShort,
  duplicateBuild,
  copyDay,
  cancelBuilds,
  restoreBuilds,
  undoCreateBuilds,
} from './builds';
export { listRuns, getRun, moveRun, cancelRun, copyRun, closeRun, floorToday } from './runs';
export {
  getOutputSheet,
  logOutput,
  undoLogOutput,
  deleteOutput,
  repriceOpenDays,
  UNDO_WINDOW_MS,
  type SignedUndoToken,
  type LogOutputResult,
} from './output';
export { previewOutputImport, commitOutputImport, previewPlanImport, commitPlanImport } from './imports';
export {
  listSchedules,
  createSchedule,
  updateSchedule,
  pauseSchedule,
  resumeSchedule,
  endSchedule,
  deleteSchedule,
  skipDate,
  previewSchedule,
  runScheduleGeneration,
} from './schedules';
export { refreshLedgerFor, settleDue } from './ledger';
export { programLocks, isLocked, assertOpen } from './locks';
export { getCloseChecklist, closeMonth, reopenMonth } from './closes';
export { getProgramSummary, getProgramRange, getStatement, statementCsv, statementPdf } from './summary';
export { programTrends, trendsCsv, shareReport, dashboardPrograms } from './reports';
export {
  listRecordLinksFor,
  linkRecord,
  unlinkRecord,
  linkPulseJob,
  unlinkPulseJob,
  allLinkedWork,
  projectProgramChips,
  programKeysByDeal,
} from './links';
export {
  variantKit,
  buildShortages,
  plannerCapacity,
  programKitPicker,
  type KitPickerItem,
  type ProgramKitPicker,
} from './kits';
export { otherPricesForCustomer } from './prices-elsewhere';
export { wizardPrefill } from './prefill';
export { saveProgramTemplate, listProgramTemplates } from './templates';
export { listDrafts, getDraft, saveDraft, deleteDraft } from './drafts';
export { draftProgramUpdate } from './updates';
export { emitProgramChanged } from './events';
export { scheduleProgramSweep, runProgramSweep, settleProgram } from './sweep';
export { setProgramClock, resetProgramClock } from './_program';
