import { describe, expect, it } from 'vitest';
import { mapHeaders } from './headers';
import { CERT_COLUMNS, readCertRow, readLevel, readSkillRow, SKILL_COLUMNS } from './skill-files';

describe('the Certifications stream (SPEC 7)', () => {
  it('reads a row and its dates', () => {
    expect(
      readCertRow({
        employee_number: '1024',
        certification_code: 'forklift',
        earned_on: '3/2/2025',
        expires_on: '',
      }),
    ).toEqual({
      values: { employee_number: '1024', certification_code: 'FORKLIFT', earned_on: '2025-03-02' },
      issues: [],
    });
  });
  it('needs a number and a code, and refuses a card that ends before it was earned', () => {
    const read = readCertRow({ earned_on: '2026-05-01', expires_on: '2026-04-01' });
    expect(read.issues.map((issue) => issue.column)).toEqual([
      'employee_number',
      'certification_code',
      'expires_on',
    ]);
  });
  it('maps the usual headers', () => {
    expect(mapHeaders(['Emp No', 'Cert', 'Issued', 'Expiration Date'], CERT_COLUMNS).columns).toEqual([
      'employee_number',
      'certification_code',
      'earned_on',
      'expires_on',
    ]);
  });
});

describe('the Skills stream (SPEC 7)', () => {
  it('reads levels as numbers or words', () => {
    expect(readLevel('2')).toEqual({ ok: true, value: 2 });
    expect(readLevel('Can train others')).toEqual({ ok: true, value: 3 });
    expect(readLevel('in training')).toEqual({ ok: true, value: 0 });
    expect(readLevel('5').ok).toBe(false);
  });
  it('reads a row with an optional kind', () => {
    expect(
      readSkillRow({
        employee_number: '1024',
        skill_kind: 'Kits',
        skill_name: '  Kit   A100 ',
        level: 'skilled',
      }).values,
    ).toEqual({ employee_number: '1024', skill_kind: 'kit', skill_name: 'Kit A100', level: 2 });
    expect(
      readSkillRow({ employee_number: '1024', skill_name: 'Line 2', level: '' }).issues[0]?.message,
    ).toBe('Level is needed.');
    expect(SKILL_COLUMNS.filter((column) => column.required).map((column) => column.key)).toEqual([
      'employee_number',
      'skill_name',
      'level',
    ]);
  });
});
