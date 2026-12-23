/** The CSV of form responses: anyone with the link can answer, so every answer is text (F-170). */
import { describe, expect, it } from 'vitest';
import type { FormField } from '@/lib/form-types';
import type { FormSubmissionDTO } from '@/lib/types';
import { responsesCsv } from './form-responses';

const field = (id: string, label: string, type: FormField['type']) =>
  ({ id, label, type }) as unknown as FormField;
const answer = (data: Record<string, unknown>, name: string): FormSubmissionDTO => ({
  id: 's1',
  taskId: null,
  data,
  submitterName: name,
  submitterEmail: null,
  createdAt: '2026-11-25T15:00:00Z',
  taskKey: 'GLOVE-1',
  taskTitle: null,
});

describe('responsesCsv', () => {
  it('writes an answer that looks like a formula as text and keeps a negative number', () => {
    const csv = responsesCsv(
      [field('q', 'Notes', 'short_text'), field('n', 'Change', 'number')],
      [answer({ q: '=1+1', n: -12.5 }, '@SUM(A1)'), answer({ q: 'Two, please', n: 3 }, 'Maya')],
    ).split('\n');
    expect(csv[0]).toBe('Sent at,Name,Email,Task,Notes,Change');
    expect(csv[1]).toMatch(/,'@SUM\(A1\),,GLOVE-1,'=1\+1,-12\.5$/);
    expect(csv[2]).toMatch(/,Maya,,GLOVE-1,"Two, please",3$/);
  });
});
