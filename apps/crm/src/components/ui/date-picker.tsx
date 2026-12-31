'use client';
/** The shared calendar and date picker. In the CRM a week starts on Sunday, in the other apps on Monday. */
import {
  Calendar as SharedCalendar,
  DatePicker as SharedDatePicker,
  RangeCalendar as SharedRangeCalendar,
  type CalendarProps,
  type DatePickerProps,
  type RangeCalendarProps,
} from '@kitstak/ui/primitives/date-picker';

export type {
  CalendarProps,
  DatePickerProps,
  DateRange,
  Matcher,
  QuickPick,
  RangeCalendarProps,
} from '@kitstak/ui/primitives/date-picker';

export function Calendar(props: CalendarProps) {
  return <SharedCalendar weekStartsOn={0} {...props} />;
}

export function RangeCalendar(props: RangeCalendarProps) {
  return <SharedRangeCalendar weekStartsOn={0} {...props} />;
}

export function DatePicker(props: DatePickerProps) {
  return <SharedDatePicker weekStartsOn={0} {...props} />;
}
