/**
 * In app notices and schedule emails, rendered per reader from `{ kind, params }` (docs/crew/SPEC.md
 * 3.3, the Pulse `renderReason` pattern). Stored rows never hold finished sentences, so a reader
 * always sees words written for them. Pure module.
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
import { formatDate } from './dates';

export const NOTICE_KINDS = [
  'schedule_published',
  'schedule_changed',
  'request_approved',
  'request_declined',
  'swap_asked',
  'swap_agreed',
  'swap_refused',
  'swap_approved',
  'swap_declined',
  'week_reopened',
  'week_approved',
  'time_off_asked',
  'time_off_approved',
  'time_off_declined',
  'time_off_cancelled',
  'called_out',
  'cert_ending',
  'cert_expired',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface NoticeShift {
  /** `YYYY-MM-DD` */
  readonly date: string;
  /** `6:00 AM to 2:30 PM` */
  readonly time: string;
  readonly area: string | null;
  readonly name: string | null;
}

export interface ScheduleNoticeParams {
  readonly siteName: string;
  readonly weekStart: string;
  readonly shifts: readonly NoticeShift[];
  readonly publishCount: number;
}

export interface RequestNoticeParams {
  readonly kind: 'pickup' | 'swap' | 'drop';
  readonly date: string;
  readonly time: string;
  readonly note: string | null;
}

export interface RenderedNotice {
  readonly title: string;
  readonly body: string;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** `Tue Dec 1` for a date. */
export function shortDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAY[day]} ${formatDate(date).replace(/, \d{4}$/, '')}`;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const asString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

/** Someone's typed words as one sentence: trimmed, with one period at the end ("fix." never becomes "fix.."). */
export function asSentence(text: string): string {
  const clean = text.trim().replace(/[.\s]+$/, '');
  if (!clean) return '';
  return /[!?]$/.test(clean) ? clean : `${clean}.`;
}

function scheduleParams(params: Readonly<Record<string, unknown>>): ScheduleNoticeParams {
  const shifts = Array.isArray(params.shifts) ? (params.shifts as NoticeShift[]) : [];
  return {
    siteName: asString(params.siteName, 'your site'),
    weekStart: asString(params.weekStart),
    shifts,
    publishCount: Number(params.publishCount ?? 1),
  };
}

/** The words of one notice. Unknown kinds read as a plain update, never as raw data. */
export function renderNotice(kind: string, params: Readonly<Record<string, unknown>>): RenderedNotice {
  if (kind === 'schedule_published' || kind === 'schedule_changed') {
    const p = scheduleParams(params);
    const week = `the week of ${formatDate(p.weekStart)}`;
    const shiftWords =
      p.shifts.length === 0
        ? 'You have no shifts that week now.'
        : `You have ${count(p.shifts.length, 'shift', 'shifts')}. First one: ${shortDay(p.shifts[0]!.date)}, ${p.shifts[0]!.time}.`;
    return kind === 'schedule_published'
      ? { title: `Your schedule for ${week} is out`, body: `${p.siteName}. ${shiftWords}` }
      : { title: `Your schedule for ${week} changed`, body: `${p.siteName}. ${shiftWords}` };
  }
  if (kind === 'request_approved' || kind === 'request_declined') {
    const what =
      asString(params.kind) === 'pickup' ? 'pick up' : asString(params.kind) === 'swap' ? 'swap' : 'drop';
    const when = `${shortDay(asString(params.date, '2000-01-01'))}, ${asString(params.time)}`;
    const note = asString(params.note).trim();
    return kind === 'request_approved'
      ? {
          title: `Your ask to ${what} a shift was approved`,
          body: `${when}.${note ? ` Note: ${asSentence(note)}` : ''}`,
        }
      : {
          title: `Your ask to ${what} a shift was declined`,
          body: `${when}.${note ? ` Note: ${asSentence(note)}` : ''}`,
        };
  }
  if (kind === 'swap_asked') {
    const at = (date: unknown, time: unknown) =>
      `${shortDay(asString(date, '2000-01-01'))}, ${asString(time)}`;
    return {
      title: `${asString(params.name, 'A coworker')} asks to swap shifts with you`,
      body: `They work your ${at(params.yourDate, params.yourTime)}. You work their ${at(params.date, params.time)}. Say yes or no in My work.`,
    };
  }
  if (
    kind === 'swap_agreed' ||
    kind === 'swap_refused' ||
    kind === 'swap_approved' ||
    kind === 'swap_declined'
  ) {
    const when = `${shortDay(asString(params.date, '2000-01-01'))}, ${asString(params.time)}.`;
    const name = asString(params.name, 'Your coworker');
    if (kind === 'swap_agreed')
      return { title: `${name} said yes to your swap`, body: `${when} Your supervisor decides next.` };
    if (kind === 'swap_refused')
      return { title: `${name} said no to your swap`, body: `${when} Your shifts stay as they are.` };
    return kind === 'swap_approved'
      ? { title: 'A swap you agreed to was approved', body: `You work ${when}` }
      : { title: 'A swap you were asked about was declined', body: `You keep ${when}` };
  }
  if (kind === 'week_reopened') {
    const exported = asString(params.exportedOn);
    return {
      title: `${asString(params.siteName, 'A site')}: the week of ${formatDate(asString(params.weekStart))} was reopened`,
      body: `${asString(params.name, 'Payroll')} reopened it: ${asSentence(asString(params.reason).trim() || 'no reason given')}${exported ? ` It was sent to payroll on ${formatDate(exported)}, so it needs a new export once it is approved again.` : ' Approve it again when the fixes are done.'}`,
    };
  }
  if (kind === 'week_approved') {
    return {
      title: `${asString(params.siteName, 'A site')}: the week of ${formatDate(asString(params.weekStart))} is approved`,
      body: `${asString(params.name, 'A supervisor')} approved ${asString(params.hours, '0.00')} hours for ${count(Number(params.people ?? 0), 'person', 'people')}. It is ready for the payroll export.`,
    };
  }
  if (
    kind === 'time_off_asked' ||
    kind === 'time_off_approved' ||
    kind === 'time_off_declined' ||
    kind === 'time_off_cancelled'
  ) {
    const start = asString(params.startDate, '2000-01-01');
    const end = asString(params.endDate, start);
    const when = start === end ? shortDay(start) : `${shortDay(start)} to ${shortDay(end)}`;
    const type = asString(params.typeName, 'Time off');
    const hours = asString(params.hours);
    const hoursWords = hours ? ` ${hours} hours.` : '';
    const note = asString(params.note).trim();
    if (kind === 'time_off_asked')
      return {
        title: `${asString(params.name, 'Someone')} asks for time off`,
        body: `${type}, ${when}.${hoursWords} Approve or decline it on Time off.`,
      };
    if (kind === 'time_off_approved')
      return {
        title: 'Your time off was approved',
        body: `${type}, ${when}.${hoursWords}${note ? ` Note: ${asSentence(note)}` : ''}`,
      };
    if (kind === 'time_off_declined')
      return {
        title: 'Your time off was declined',
        body: `${type}, ${when}.${note ? ` Why: ${asSentence(note)}` : ''}`,
      };
    return {
      title: 'Your time off was cancelled',
      body: `${type}, ${when}. ${asString(params.name, 'Your supervisor')} cancelled it.${note ? ` Why: ${asSentence(note)}` : ''}`,
    };
  }
  if (kind === 'called_out') {
    const note = asString(params.note).trim();
    return {
      title: `${asString(params.name, 'Someone')} will miss a shift`,
      body: `${shortDay(asString(params.date, '2000-01-01'))}, ${asString(params.time)} at ${asString(params.siteName, 'your site')}.${note ? ` They said: ${asSentence(note)}` : ''} The slot may need someone else.`,
    };
  }
  if (kind === 'cert_ending' || kind === 'cert_expired') {
    const who = asString(params.name, 'Someone');
    const type = asString(params.typeName, 'A');
    const day = formatDate(asString(params.expiresOn, '2000-01-01'));
    const where = asString(params.siteName) ? ` at ${asString(params.siteName)}` : '';
    return kind === 'cert_ending'
      ? {
          title: `${who}'s ${type} card ends soon`,
          body: `It is good through ${day}${where}. Add the new card on their Skills tab once they renew it.`,
        }
      : {
          title: `${who}'s ${type} card has expired`,
          body: `It ended ${day}${where}. Shifts that need this card will warn until a new one is added.`,
        };
  }
  return { title: 'An update from Crew', body: 'Open My work to see it.' };
}

/** The schedule email (subject, lines and closing) as plain parts for `@kitstak/mail/layout`. */
export function scheduleEmailParts(
  kind: 'schedule_published' | 'schedule_changed',
  params: Readonly<Record<string, unknown>>,
): {
  readonly subject: string;
  readonly heading: string;
  readonly intro: string;
  readonly rows: { readonly label: string; readonly value: string }[];
} {
  const p = scheduleParams(params);
  const rendered = renderNotice(kind, params);
  return {
    subject: rendered.title,
    heading: rendered.title,
    intro:
      p.shifts.length === 0
        ? `${p.siteName}. You have no shifts that week now.`
        : `${p.siteName}. Here are your shifts.`,
    rows: p.shifts.map((shift) => ({
      label: shortDay(shift.date),
      value: [shift.time, shift.area ?? shift.name].filter(Boolean).join(', '),
    })),
  };
}
