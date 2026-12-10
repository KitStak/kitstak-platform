/** Which report panels have something to show (docs/design/UI-NOISE.md rule 4: no chart with one point). */
import { hasTrend } from '@/lib/noise';
import type { ReportDTO } from '@/lib/types';

/** A panel with one bar repeats the tile above it, so it is drawn from two people up. */
export const showsWorkload = (report: Pick<ReportDTO, 'people'>): boolean =>
  report.people.filter((person) => person.open > 0).length > 1;
export const showsOverdueByPerson = (report: Pick<ReportDTO, 'people'>): boolean =>
  report.people.filter((person) => person.overdue > 0).length > 1;
/** A line through one day, or columns with one week in them, says nothing a tile does not. */
export const showsBurn = (report: Pick<ReportDTO, 'burn'>): boolean =>
  report.burn.filter((point) => (point.scope ?? 0) > 0).length > 1;
export const showsVelocity = (report: Pick<ReportDTO, 'weeks'>): boolean =>
  hasTrend(report.weeks.map((week) => week.completed));
export const showsCycleTime = (report: Pick<ReportDTO, 'weeks'>): boolean =>
  report.weeks.filter((week) => week.medianCycleDays !== null).length > 1;
