import { PulseShot } from './pulse-shot';

/*
 * Eight of the nine screenshot slots of the Pulse page (the ninth is in pulse-section-math.tsx).
 * Each one is a PulseShot: the real product screenshot from pulse-shots.ts.
 */

/** Home: the answer in words, the month in four numbers and the jobs that need you. */
export function PulseHeroVisual() {
  return <PulseShot slot="hero" onBrand />;
}

/** Profit by job, type, client and service. */
export function ProfitByJobVisual() {
  return <PulseShot slot="profit" />;
}

/** Log work: one row per job for the day. */
export function DailyEntryVisual() {
  return <PulseShot slot="log" />;
}

/** Plan against actual for one job. */
export function PlanVsActualVisual() {
  return <PulseShot slot="plan" />;
}

/** What an hour really costs. */
export function CostRatesVisual() {
  return <PulseShot slot="rates" />;
}

interface RiskVisualProps {
  /** Set on the navy band of the Pulse page, so the caption is light. */
  readonly onBrand?: boolean;
  /** Set on the home page, where the picture sits beside the copy. */
  readonly inSideColumn?: boolean;
}

/** The Jobs list, worst first. */
export function RiskVisual({ onBrand = false, inSideColumn = false }: RiskVisualProps) {
  return <PulseShot slot="risk" onBrand={onBrand} inSideColumn={inSideColumn} />;
}

/** The spreadsheet import check. */
export function CsvVisual() {
  return <PulseShot slot="csv" />;
}

/** Pulse beside the other KitStak apps. */
export function PulseStackVisual() {
  return <PulseShot slot="stack" onBrand />;
}
