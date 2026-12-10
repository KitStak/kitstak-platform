/**
 * The schedule DTO walk (docs/crew/SPEC.md 3.2 and 3.3): the week grid built as every role. Draft
 * weeks are for builders only; a lead sees their crew and open slots; leads and viewers get no
 * warnings, override reasons or notes; no schedule DTO has a pay, private or attendance field.
 */
import { describe, expect, it } from 'vitest';
import { CREW_ROLES, resolveRole, type CrewRole } from '@kitstak/crew-bridge';
import {
  scheduleSight,
  toWeekBody,
  type RawAssignment,
  type RawPerson,
  type RawShift,
  type WeekInput,
  type WeekState,
} from './schedule-dto';
import { canCrew } from '@/lib/permissions';

const at = (iso: string) => new Date(iso);
const shift = (id: string, date: string, extra: Partial<RawShift> = {}): RawShift => ({
  id,
  version: 1,
  siteId: 's1',
  workDate: date,
  startAt: at(`${date}T11:00:00Z`),
  endAt: at(`${date}T19:30:00Z`),
  unpaidBreakMinutes: 30,
  headcount: 3,
  areaId: 'a1',
  areaName: 'Kitting line 1',
  templateId: 't1',
  templateCode: 'FIRST',
  templateName: 'First',
  color: null,
  status: 'active',
  note: 'Bring gloves, pay is $19.50',
  leadPersonId: null,
  ...extra,
});
const person = (id: string, leadPersonId: string | null): RawPerson => ({
  id,
  number: id.toUpperCase(),
  firstName: id,
  lastName: 'Test',
  preferredName: null,
  kind: 'employee',
  status: 'active',
  homeSiteId: 's1',
  usualAreaId: 'a1',
  usualAreaName: 'Kitting line 1',
  leadPersonId,
});

const PEOPLE = [
  person('lead', null),
  person('crew1', 'lead'),
  person('other', null),
  person('ledshift', null),
];
const SHIFTS = [
  shift('sh1', '2026-12-01'),
  shift('sh2', '2026-12-02', { headcount: 1 }),
  shift('sh3', '2026-12-03', { leadPersonId: 'lead', headcount: 1 }),
];
const ASSIGNED: RawAssignment[] = [
  { id: 'x1', shiftId: 'sh1', personId: 'crew1', overrideReason: 'Owner said yes' },
  { id: 'x2', shiftId: 'sh2', personId: 'other', overrideReason: null },
  { id: 'x3', shiftId: 'sh3', personId: 'ledshift', overrideReason: null },
];

function input(status: WeekState['status']): WeekInput {
  return {
    timezone: 'America/New_York',
    dates: ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'],
    state: {
      exists: true,
      status,
      version: 3,
      publishCount: status === 'published' ? 1 : 0,
      publishedAt: null,
      changedSincePublish: false,
    },
    shifts: SHIFTS,
    assignments: ASSIGNED,
    people: PEOPLE,
    warnings: new Map([
      ['x1', [{ kind: 'over_hours' as const, text: 'Over 40 hours this week (41.00 scheduled).' }]],
    ]),
  };
}

const sightFor = (role: CrewRole, linkedPersonId: string | null = role === 'lead' ? 'lead' : null) => {
  const access = {
    ...resolveRole({ explicit: { role, siteIds: null }, orgRole: 'member', defaultMemberRole: 'none' }),
    linkedPersonId,
  };
  return scheduleSight(access, true, { draft: canCrew(role, 'schedule:draft') });
};

const FORBIDDEN_KEYS =
  /wage|salary|exempt|emergency|address|phone|email|private|attendance|^late|noCall|no_call|^pay(Type)?$/i;
const MONEY = /[$€£]\s?\d/;

function walk(
  value: unknown,
  keys: string[] = [],
  strings: string[] = [],
): { keys: string[]; strings: string[] } {
  if (Array.isArray(value)) value.forEach((item) => walk(item, keys, strings));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      keys.push(key);
      walk(inner, keys, strings);
    }
  } else if (typeof value === 'string') strings.push(value);
  return { keys, strings };
}

describe('schedule DTO sight (SPEC 3.2)', () => {
  it.each(CREW_ROLES.filter((role) => role !== 'none'))(
    '%s gets no pay, private or attendance field',
    (role) => {
      const body = toWeekBody(input('published'), sightFor(role));
      const { keys, strings } = walk(body);
      expect(keys.filter((key) => FORBIDDEN_KEYS.test(key) && key !== 'paidMinutes')).toEqual([]);
      if (role === 'lead' || role === 'viewer')
        expect(strings.filter((text) => MONEY.test(text))).toEqual([]);
    },
  );

  it('hides a draft from leads and viewers, and shows it to builders', () => {
    for (const role of ['lead', 'viewer'] as const) {
      const body = toWeekBody(input('draft'), sightFor(role));
      expect(body.visible).toBe(false);
      expect(body.shifts).toEqual([]);
      expect(body.people).toEqual([]);
    }
    for (const role of ['owner', 'admin', 'payroll', 'supervisor'] as const)
      expect(toWeekBody(input('draft'), sightFor(role)).shifts).toHaveLength(3);
  });

  it('gives builders warnings and reasons, and leads and viewers neither', () => {
    const builder = toWeekBody(input('published'), sightFor('supervisor'));
    expect(builder.canEdit).toBe(true);
    expect(builder.shifts[0]!.assignments[0]!.warnings).toHaveLength(1);
    expect(builder.shifts[0]!.assignments[0]!.overrideReason).toBe('Owner said yes');
    for (const role of ['lead', 'viewer'] as const) {
      const body = toWeekBody(input('published'), sightFor(role));
      expect(body.detailsHidden).toBe(true);
      expect(body.canEdit).toBe(false);
      for (const chip of body.shifts.flatMap((entry) => entry.assignments)) {
        expect(chip.warnings).toBeNull();
        expect(chip.overrideReason).toBeNull();
      }
      expect(body.shifts.every((entry) => entry.note === null)).toBe(true);
    }
  });

  it('shows a lead their crew, people on shifts they lead, and open slots, nothing else', () => {
    const body = toWeekBody(input('published'), sightFor('lead'));
    const seen = body.shifts.flatMap((entry) => entry.assignments.map((chip) => chip.personId)).sort();
    expect(seen).toEqual(['crew1', 'ledshift']);
    expect(body.people.map((row) => row.id).sort()).toEqual(['crew1', 'ledshift']);
    // On another day a person from a shift the lead leads is not theirs to see (the rule is per date).
    const other = toWeekBody(
      {
        ...input('published'),
        assignments: [...ASSIGNED, { id: 'x4', shiftId: 'sh1', personId: 'ledshift', overrideReason: null }],
      },
      sightFor('lead'),
    );
    expect(
      other.shifts.find((entry) => entry.id === 'sh1')!.assignments.map((chip) => chip.personId),
    ).toEqual(['crew1']);
    expect(other.people.find((row) => row.id === 'ledshift')!.minutes).toBe(480);
    // sh2 is full with someone else: hidden. sh1 has open slots and crew1.
    expect(body.shifts.map((entry) => entry.id)).toEqual(['sh1', 'sh3']);
    expect(body.shifts[0]!.openSlots).toBe(2);
  });

  it('gives a lead with no linked person no crew, only open slots', () => {
    const body = toWeekBody(input('published'), sightFor('lead', null));
    expect(body.shifts.flatMap((entry) => entry.assignments)).toEqual([]);
    expect(body.shifts.map((entry) => entry.id)).toEqual(['sh1']);
  });

  it('a viewer sees every published assignment', () => {
    const body = toWeekBody(input('published'), sightFor('viewer'));
    expect(body.shifts.flatMap((entry) => entry.assignments)).toHaveLength(3);
    expect(body.days[2]).toMatchObject({ date: '2026-12-01', people: 1, minutes: 480, openSlots: 2 });
  });
});
