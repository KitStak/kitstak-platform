/**
 * The attendance story of the `kitstak` seed (docs/crew/SPEC.md section 10): at MLT1, on the most recent
 * past days with shifts, three people come in late, one leaves early, one never comes (no call no show)
 * and one is out on approved time off (no event). Phase 3 makes the punches that way; Phase 5 approves
 * the time off and runs the day rollover, which finds the events: the seed never writes an event.
 * Pure: the same rows give the same story, so both phases agree.
 */
export interface StoryRow {
  readonly personId: string;
  readonly number: string;
  readonly workDate: string;
}

export type StoryRole = 'late' | 'early_out' | 'no_show' | 'time_off';

export interface StoryPick {
  readonly role: StoryRole;
  readonly personId: string;
  readonly workDate: string;
  /** Minutes late or early for the punch. */
  readonly minutes: number;
}

/** People with other parts in the Phase 3 and 4 story (forgotten clock outs, the open meal, today's lates) sit out. */
const BUSY = new Set([0, 1, 2, 6, 9]);
const ROLES: readonly { readonly role: StoryRole; readonly minutes: number }[] = [
  { role: 'late', minutes: 17 },
  { role: 'late', minutes: 12 },
  { role: 'late', minutes: 9 },
  { role: 'early_out', minutes: 45 },
  { role: 'no_show', minutes: 0 },
  { role: 'time_off', minutes: 0 },
];

export function attendanceStory(rows: readonly StoryRow[], today: string): StoryPick[] {
  const order = [
    ...new Set([...rows].sort((a, b) => a.number.localeCompare(b.number)).map((row) => row.personId)),
  ];
  const eligible = (personId: string) => {
    const i = order.indexOf(personId);
    return i >= 3 && !BUSY.has(i) && i % 10 !== 7;
  };
  const dates = [...new Set(rows.filter((row) => row.workDate < today).map((row) => row.workDate))]
    .sort()
    .reverse();
  const used = new Set<string>();
  const out: StoryPick[] = [];
  let dateIndex = 0;
  for (const part of ROLES) {
    let picked: StoryPick | null = null;
    for (let tries = 0; tries < dates.length && !picked; tries += 1) {
      const date = dates[(dateIndex + tries) % dates.length]!;
      const person = rows
        .filter((row) => row.workDate === date && eligible(row.personId) && !used.has(row.personId))
        .sort((a, b) => a.number.localeCompare(b.number))[0];
      if (person) {
        picked = { role: part.role, personId: person.personId, workDate: date, minutes: part.minutes };
        dateIndex = (dateIndex + tries + 1) % Math.max(1, dates.length);
      }
    }
    if (!picked) continue;
    used.add(picked.personId);
    out.push(picked);
  }
  return out;
}

/** The pick for a person on a date, if any. */
export function storyFor(story: readonly StoryPick[], personId: string, workDate: string): StoryPick | null {
  return story.find((pick) => pick.personId === personId && pick.workDate === workDate) ?? null;
}
