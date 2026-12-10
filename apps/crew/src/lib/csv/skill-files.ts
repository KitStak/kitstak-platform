/**
 * The Certifications and Skills streams (docs/crew/SPEC.md section 7):
 *   certifications.csv  employee_number*, certification_code*, earned_on, expires_on, note
 *                       row match (employee_number, certification_code, earned_on)
 *   skills.csv          employee_number*, skill_kind, skill_name*, level* (0 to 3, or the level in words)
 *                       row match (employee_number, skill_kind, skill_name)
 * Their columns, help, examples and the pure reader of one row. The server resolves the person, the
 * certification type and the skill. A blank `expires_on` means "work it out from the months the
 * certification is good for", the same as the form.
 */
import { SKILL_KINDS, SKILL_LEVEL_LABELS, type SkillKind } from '../certs';
import {
  cleanCell,
  normalizeChoice,
  parseChoice,
  parseCode,
  parseDate,
  parseText,
  type Coerced,
} from './coerce';
import type { MappableColumn } from './headers';

export interface StreamColumn extends MappableColumn {
  readonly key: string;
  readonly label: string;
  readonly help: string;
  readonly required: boolean;
  readonly examples: readonly [string, string];
}

export interface StreamIssue {
  readonly column: string | null;
  readonly level: 'error' | 'warning';
  readonly message: string;
}

const col = (
  key: string,
  label: string,
  help: string,
  examples: readonly [string, string],
  required: boolean,
  aliases: readonly string[],
): StreamColumn => ({ key, label, help, examples, required, aliases });

export const CERT_COLUMNS: readonly StreamColumn[] = [
  col(
    'employee_number',
    'Employee number',
    'The number of the person, as in People.',
    ['1024', 'T-1003'],
    true,
    ['number', 'employee id', 'emp no', 'id'],
  ),
  col(
    'certification_code',
    'Certification code',
    'The code from Skills, Certification types, like FORKLIFT.',
    ['FORKLIFT', 'HAZMAT'],
    true,
    ['certification', 'cert', 'cert code', 'code', 'license'],
  ),
  col(
    'earned_on',
    'Earned on',
    'The day the card was earned, like 2026-03-02.',
    ['2025-03-02', '2026-06-15'],
    false,
    ['earned', 'issued', 'issue date', 'date earned'],
  ),
  col(
    'expires_on',
    'Ends on',
    'The last day the card is good. Leave it empty and Crew works it out from the months the certification is good for.',
    ['', '2028-06-14'],
    false,
    ['expires', 'expiration', 'expiry', 'expiration date', 'ends', 'valid until'],
  ),
  col('note', 'Note', 'Anything else, like the trainer.', ['', 'Trained by Ana'], false, [
    'notes',
    'comment',
  ]),
];

export const SKILL_COLUMNS: readonly StreamColumn[] = [
  col(
    'employee_number',
    'Employee number',
    'The number of the person, as in People.',
    ['1024', 'T-1003'],
    true,
    ['number', 'employee id', 'emp no', 'id'],
  ),
  col(
    'skill_kind',
    'Skill kind',
    'kit, line, program or other. Empty finds the skill by its name.',
    ['kit', 'line'],
    false,
    ['kind', 'type', 'skill type'],
  ),
  col(
    'skill_name',
    'Skill name',
    'The name from the Skills list, like Kit A100. A new name is added to the list.',
    ['Kit A100', 'Line 2'],
    true,
    ['skill', 'name', 'trained on'],
  ),
  col(
    'level',
    'Level',
    '0 In training, 1 Can do it, 2 Skilled, 3 Can train others. The words work too.',
    ['2', 'Can do it'],
    true,
    ['skill level', 'rating'],
  ),
];

export type SkillStream = 'certifications' | 'skills';
export const STREAM_COLUMNS: Readonly<Record<SkillStream, readonly StreamColumn[]>> = {
  certifications: CERT_COLUMNS,
  skills: SKILL_COLUMNS,
};

export interface CertRowValues {
  readonly employee_number?: string;
  readonly certification_code?: string;
  readonly earned_on?: string;
  readonly expires_on?: string;
  readonly note?: string;
}

export interface SkillRowValues {
  readonly employee_number?: string;
  readonly skill_kind?: SkillKind;
  readonly skill_name?: string;
  readonly level?: number;
}

const LEVEL_WORDS: Readonly<Record<string, number>> = Object.fromEntries([
  ...Object.entries(SKILL_LEVEL_LABELS).map(([level, label]) => [normalizeChoice(label), Number(level)]),
  ['training', 0],
  ['trainee', 0],
  ['learning', 0],
  ['trained', 1],
  ['can_do', 1],
  ['expert', 3],
  ['trainer', 3],
]);

export function readLevel(text: string): Coerced<number> {
  const plain = text.trim();
  if (/^[0-3]$/.test(plain)) return { ok: true, value: Number(plain) };
  const word = LEVEL_WORDS[normalizeChoice(plain)];
  if (word !== undefined) return { ok: true, value: word };
  return {
    ok: false,
    message: `${plain} is not a level. Use 0, 1, 2 or 3 (In training, Can do it, Skilled, Can train others).`,
  };
}

function read<T>(
  cells: Readonly<Record<string, string | undefined>>,
  columns: readonly StreamColumn[],
  readers: Readonly<Record<string, (text: string) => Coerced<unknown>>>,
): { readonly values: T; readonly issues: StreamIssue[] } {
  const values: Record<string, unknown> = {};
  const issues: StreamIssue[] = [];
  for (const column of columns) {
    const text = cleanCell(cells[column.key]);
    if (text === '') {
      if (column.required)
        issues.push({ column: column.key, level: 'error', message: `${column.label} is needed.` });
      continue;
    }
    const got = readers[column.key]!(text);
    if (got.ok) values[column.key] = got.value;
    else issues.push({ column: column.key, level: 'error', message: got.message });
  }
  return { values: values as T, issues };
}

/** Reads one certifications row. Never throws. */
export function readCertRow(cells: Readonly<Record<string, string | undefined>>): {
  readonly values: CertRowValues;
  readonly issues: StreamIssue[];
} {
  const out = read<CertRowValues>(cells, CERT_COLUMNS, {
    employee_number: (text) => parseCode(text, 40),
    certification_code: (text) => parseCode(text.toUpperCase().replace(/[\s-]+/g, '_'), 16),
    earned_on: (text) => parseDate(text),
    expires_on: (text) => parseDate(text),
    note: (text) => parseText(text, 500),
  });
  if (out.values.earned_on && out.values.expires_on && out.values.expires_on < out.values.earned_on)
    out.issues.push({ column: 'expires_on', level: 'error', message: 'The card ends before it was earned.' });
  return out;
}

/** Reads one skills row. Never throws. */
export function readSkillRow(cells: Readonly<Record<string, string | undefined>>): {
  readonly values: SkillRowValues;
  readonly issues: StreamIssue[];
} {
  return read<SkillRowValues>(cells, SKILL_COLUMNS, {
    employee_number: (text) => parseCode(text, 40),
    skill_kind: (text) =>
      parseChoice(text, SKILL_KINDS, {
        kits: 'kit',
        lines: 'line',
        programs: 'program',
        product: 'kit',
        item: 'kit',
      }),
    skill_name: (text) => parseText(text.replace(/\s+/g, ' ').trim(), 80),
    level: (text) => readLevel(text),
  });
}
