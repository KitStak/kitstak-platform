/** The Responses tab of a form: the text of an answer and the CSV of the responses. */
import { csvLine } from '@/lib/csv';
import type { FormField } from '@/lib/form-types';
import type { FormSubmissionDTO } from '@/lib/types';

/** One answer as the text a person reads: option labels, Yes or No, or the answer itself. */
export function answerText(field: FormField, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (field.type === 'checkbox') return value ? 'Yes' : 'No';
  if (Array.isArray(value))
    return value.map((id) => field.options?.find((o) => o.id === id)?.label ?? String(id)).join(', ');
  if (field.type === 'select') return field.options?.find((o) => o.id === value)?.label ?? String(value);
  return String(value);
}

/** CSV of the responses: who sent it, the task it made, then one column per question. */
export function responsesCsv(fields: readonly FormField[], list: readonly FormSubmissionDTO[]): string {
  const header = ['Sent at', 'Name', 'Email', 'Task', ...fields.map((f) => f.label)];
  const rows = list.map((s) => [
    new Date(s.createdAt).toLocaleString(),
    s.submitterName ?? '',
    s.submitterEmail ?? '',
    s.taskKey ?? '',
    ...fields.map((f) => answerText(f, s.data[f.id])),
  ]);
  return [header, ...rows].map(csvLine).join('\n');
}
