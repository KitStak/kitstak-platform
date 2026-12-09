/**
 * Punch fixes (docs/crew/SPEC.md 4.6): the reason picker and the plain words for each kind of fix.
 * Pure module, safe in client code.
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
export const EDIT_REASON_CODES = [
  'forgot_in',
  'forgot_out',
  'missed_break',
  'wrong_time',
  'wrong_site',
  'wrong_job',
  'duplicate',
  'other',
] as const;
export type EditReasonCode = (typeof EDIT_REASON_CODES)[number];

export const EDIT_REASON_LABELS: Readonly<Record<EditReasonCode, string>> = {
  forgot_in: 'Forgot to clock in',
  forgot_out: 'Forgot to clock out',
  missed_break: 'Missed a break punch',
  wrong_time: 'Wrong time',
  wrong_site: 'Wrong site',
  wrong_job: 'Wrong job or area',
  duplicate: 'Tapped twice',
  other: 'Something else',
};

/** The plain name of each punch kind. */
export const PUNCH_LABELS: Readonly<Record<string, string>> = {
  in: 'Clock in',
  out: 'Clock out',
  break_start: 'Start break',
  break_end: 'End break',
  switch: 'Switch',
};

export const EDIT_KINDS = ['add', 'change', 'void'] as const;
export type EditKind = (typeof EDIT_KINDS)[number];

export const EDIT_KIND_LABELS: Readonly<Record<EditKind, string>> = {
  add: 'Added a punch',
  change: 'Changed a punch',
  void: 'Removed a punch',
};

/** The reason most fixes of an exception need, to preselect in the picker. */
export function suggestedReason(
  exception: string | null | undefined,
  punchKind?: string | null,
): EditReasonCode {
  if (exception === 'missing_out') return 'forgot_out';
  if (exception === 'missing_break_end') return 'missed_break';
  if (exception === 'overlap') return 'duplicate';
  if (exception === 'sequence') return 'other';
  if (punchKind === 'in') return 'forgot_in';
  if (punchKind === 'out') return 'forgot_out';
  if (punchKind === 'break_start' || punchKind === 'break_end') return 'missed_break';
  return 'wrong_time';
}

/** The punch a supervisor most likely needs to add for an exception. */
export function suggestedPunch(
  exception: string | null | undefined,
): 'in' | 'out' | 'break_start' | 'break_end' {
  if (exception === 'missing_break_end') return 'break_end';
  if (exception === 'missing_out') return 'out';
  return 'in';
}

/** The smallest reason text the database takes (CHECK length >= 3). */
export const MIN_REASON_LENGTH = 3;
