/**
 * @kitstak/db/programs: the shared program money reader (docs/programs/SPEC.md 4.3.1) and the
 * workspace calendar merge. Projects, pm-bridge and Pulse read program money only through here.
 */
export {
  COUNTED_OUTPUT,
  loadBuildHoursByDay,
  loadPrepTimeByDay,
  loadProgramFacts,
  loadProgramBuilds,
  loadProgramMonthInputs,
  loadPublishedVersions,
  loadTrailingDays,
  programsAvailable,
  readBuildOutput,
  readProgramLedger,
  readProgramMonth,
  resetProgramsAvailability,
  type ProgramBuildRow,
  type ProgramFacts,
  type ProgramLedgerRow,
  type ProgramMonthInputs,
  type ProgramMonthRead,
  type ProgramsAvailability,
  type ProgramTrailingDay,
} from './loader';
export {
  DEFAULT_PROGRAM_TIMEZONE,
  DEFAULT_WORKING_DAYS,
  isKnownTimezone,
  mergeProgramCalendar,
  parseHolidays,
  parsePausedRanges,
  safeTimezone,
  type OrgCalendarFacts,
  type ProgramCalendarFacts,
} from './calendar';
export type { Executor } from './executor';
export {
  MONEY_READ_CASES,
  canReadProgramMoney,
  type MoneyOrgRole,
  type MoneyProjectRole,
  type MoneyReadCase,
  type MoneyReadInput,
} from './money-access';
