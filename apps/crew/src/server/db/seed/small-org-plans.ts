/**
 * The two small Crew stories of docs/crew/SPEC.md section 10, as plain data (pure, so a test can read
 * them): `northwind-robotics`, a kitting cell in California that shows daily overtime, double time and
 * meal checks, and `crew-only`, a small co-packer with no other KitStak app that starts from a
 * spreadsheet. `small-orgs.ts` writes them through the domain layer.
 */
import type { PlanActivity } from '@/lib/plan';
import type { RulePreset } from '@/lib/time/presets';
import type { CrewRole } from '@/lib/permissions';

export type SmallOrgSlug = 'northwind-robotics' | 'crew-only';
export const SMALL_ORG_SLUGS: readonly SmallOrgSlug[] = ['northwind-robotics', 'crew-only'];
export const isSmallOrgSlug = (slug: string): slug is SmallOrgSlug =>
  (SMALL_ORG_SLUGS as readonly string[]).includes(slug);

export interface SmallPerson {
  readonly number: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly kind: 'employee' | 'temp';
  readonly area: string;
  readonly classCode: string;
  readonly leadNumber: string | null;
  readonly agencyRef: string | null;
  readonly startOffsetDays: number;
  readonly language: 'en' | 'es';
  readonly userEmail: string | null;
  readonly wage: string | null;
}

export interface PunchStory {
  /** A late clock in on the latest past weekday of this week (minutes after the start). */
  readonly lateMinutes: number | null;
  /** One missing clock out yesterday (a fix on Time). */
  readonly missingOutYesterday: boolean;
  /** Last week: one person works 07:00 to 21:00 with two meals (13 hours worked, double time past 12). */
  readonly longDay: boolean;
  /** Last week: one person adds a Saturday after 40 hours (weekly overtime). */
  readonly saturdayAfter40: boolean;
  /** Last week: one person never takes a meal on a 10 hour day. */
  readonly mealMissed: boolean;
  /** Last week: one person takes a 20 minute meal. */
  readonly mealShort: boolean;
}

export interface SmallOrgPlan {
  readonly slug: SmallOrgSlug;
  readonly site: {
    readonly code: string;
    readonly name: string;
    readonly timezone: string;
    readonly preset: Exclude<RulePreset, 'custom'>;
  };
  readonly areas: readonly { readonly code: string; readonly name: string }[];
  readonly classes: readonly {
    readonly code: string;
    readonly name: string;
    readonly kind: 'employee' | 'temp_agency';
    readonly isDefault: boolean;
    readonly tempWage?: string;
  }[];
  readonly agency: { readonly name: string; readonly email: string; readonly phone: string } | null;
  readonly template: {
    readonly code: string;
    readonly name: string;
    readonly startTime: string;
    readonly endTime: string;
    readonly weekdays: readonly number[];
  };
  /** How the people come in: written one by one, or loaded through the people importer as a file. */
  readonly peopleBy: 'domain' | 'import';
  readonly people: readonly SmallPerson[];
  readonly roles: readonly { readonly email: string; readonly role: CrewRole }[];
  /** Last week is exported to payroll after approval (the crew-only owner has not set up payroll yet). */
  readonly exportLastWeek: boolean;
  /** Open slots on next week's draft. */
  readonly openSlots: number;
  readonly punches: PunchStory;
  readonly timeOff: { readonly approved: number; readonly pending: number };
  readonly certs: readonly {
    readonly code: string;
    readonly name: string;
    readonly validMonths: number;
    readonly cardRequired: boolean;
  }[];
  /** Cards: every Nth person holds the first type; `endingInDays` makes one end soon. */
  readonly cardEvery: number;
  readonly endingInDays: number | null;
  readonly paces: readonly {
    readonly activity: PlanActivity;
    readonly unitLabel: string;
    readonly pace: string;
    readonly note: string;
  }[];
  readonly work: readonly {
    readonly key: string;
    readonly label: string;
    readonly activity: PlanActivity;
    readonly base: number;
    readonly step: number;
    readonly setupHours?: string;
  }[];
  readonly signals: readonly {
    readonly key: string;
    readonly title: string;
    readonly inDays: number;
    readonly peoplePerDay: string | null;
    readonly note: string;
  }[];
}

const FIRST = [
  'Elena',
  'Marco',
  'Priya',
  'Owen',
  'Camila',
  'Theo',
  'Nadia',
  'Felipe',
  'Jun',
  'Grace',
  'Rafael',
  'Ines',
  'Caleb',
  'Mina',
  'Tomas',
  'Leah',
  'Arjun',
  'Rosa',
  'Dmitri',
  'Zoe',
  'Hugo',
  'Amara',
  'Kenji',
  'Lena',
];
const LAST = [
  'Vasquez',
  'Romano',
  'Iyer',
  'Fletcher',
  'Duarte',
  'Lindqvist',
  'Haddad',
  'Ochoa',
  'Takeda',
  'Mbeki',
  'Serrano',
  'Kowalski',
  'Price',
  'Sato',
  'Navarro',
  'Abbott',
  'Mehta',
  'Quinn',
  'Petrov',
  'Lambert',
  'Moreau',
  'Okonkwo',
  'Ito',
  'Fischer',
];

function northwindPeople(): SmallPerson[] {
  const areas = ['BUILD', 'TEST', 'CRATE'] as const;
  const out: SmallPerson[] = [
    {
      number: '2001',
      firstName: 'Daniel',
      lastName: 'Okafor',
      kind: 'employee',
      area: 'BUILD',
      classCode: 'TECH',
      leadNumber: null,
      agencyRef: null,
      startOffsetDays: -1600,
      language: 'en',
      userEmail: 'daniel@northwind-robotics.example',
      wage: '34.00',
    },
    {
      number: '2002',
      firstName: 'Ethan',
      lastName: 'Brooks',
      kind: 'employee',
      area: 'BUILD',
      classCode: 'TECH',
      leadNumber: null,
      agencyRef: null,
      startOffsetDays: -900,
      language: 'en',
      userEmail: 'ethan@northwind-robotics.example',
      wage: '29.00',
    },
  ];
  for (let i = 0; out.length < 20; i += 1) {
    out.push({
      number: String(2003 + i),
      firstName: FIRST[i]!,
      lastName: LAST[i]!,
      kind: 'employee',
      area: areas[i % 3]!,
      classCode: 'TECH',
      leadNumber: '2002',
      agencyRef: null,
      startOffsetDays: -90 - i * 37,
      language: i % 4 === 1 ? 'es' : 'en',
      userEmail: null,
      wage: (24 + (i % 6)).toFixed(2),
    });
  }
  for (let i = 0; i < 4; i += 1) {
    out.push({
      number: `T-${2101 + i}`,
      firstName: FIRST[18 + i]!,
      lastName: LAST[18 + i]!,
      kind: 'temp',
      area: 'CRATE',
      classCode: 'TEMP',
      leadNumber: '2002',
      agencyRef: `CS-${7701 + i}`,
      startOffsetDays: -14 + i,
      language: 'es',
      userEmail: null,
      wage: null,
    });
  }
  return out;
}

function crewOnlyPeople(): SmallPerson[] {
  const out: SmallPerson[] = [
    {
      number: '101',
      firstName: 'Marisol',
      lastName: 'Reyes',
      kind: 'employee',
      area: 'LINE1',
      classCode: 'EMP',
      leadNumber: null,
      agencyRef: null,
      startOffsetDays: -2100,
      language: 'en',
      userEmail: 'floor@crew-only.example',
      wage: '23.00',
    },
  ];
  for (let i = 0; out.length < 12; i += 1) {
    out.push({
      number: String(102 + i),
      firstName: FIRST[(i + 5) % FIRST.length]!,
      lastName: LAST[(i * 5 + 3) % LAST.length]!,
      kind: 'employee',
      area: i % 3 === 2 ? 'PACK' : 'LINE1',
      classCode: 'EMP',
      leadNumber: '101',
      agencyRef: null,
      startOffsetDays: -60 - i * 45,
      language: i % 3 === 0 ? 'es' : 'en',
      userEmail: null,
      wage: (17 + (i % 4) * 0.5).toFixed(2),
    });
  }
  return out;
}

export const NORTHWIND_PLAN: SmallOrgPlan = {
  slug: 'northwind-robotics',
  site: { code: 'OAK1', name: 'Oakland build cell', timezone: 'America/Los_Angeles', preset: 'california' },
  areas: [
    { code: 'BUILD', name: 'Build cell' },
    { code: 'TEST', name: 'Test' },
    { code: 'CRATE', name: 'Crating' },
  ],
  classes: [
    { code: 'TECH', name: 'Assembly tech', kind: 'employee', isDefault: true },
    { code: 'TEMP', name: 'Temp crater', kind: 'temp_agency', isDefault: false, tempWage: '21.00' },
  ],
  agency: { name: 'Coastline Staffing', email: 'dispatch@coastline-staffing.example', phone: '555-0182' },
  template: { code: 'DAY', name: 'Day', startTime: '07:00', endTime: '17:30', weekdays: [1, 2, 3, 4] },
  peopleBy: 'domain',
  people: northwindPeople(),
  roles: [
    { email: 'maya@northwind-robotics.example', role: 'owner' },
    { email: 'daniel@northwind-robotics.example', role: 'supervisor' },
    { email: 'ethan@northwind-robotics.example', role: 'lead' },
  ],
  exportLastWeek: true,
  openSlots: 2,
  punches: {
    lateMinutes: null,
    missingOutYesterday: false,
    longDay: true,
    saturdayAfter40: true,
    mealMissed: true,
    mealShort: true,
  },
  timeOff: { approved: 2, pending: 1 },
  certs: [
    { code: 'TORQUE', name: 'Torque tool', validMonths: 24, cardRequired: false },
    { code: 'ESD', name: 'ESD safe handling', validMonths: 12, cardRequired: false },
  ],
  cardEvery: 3,
  endingInDays: 18,
  paces: [
    {
      activity: 'kit_build',
      unitLabel: 'robot arms',
      pace: '0.5',
      note: 'Two hours of build per arm, with test.',
    },
    { activity: 'other', unitLabel: 'crates', pace: '4', note: 'Crating and labels per finished arm.' },
  ],
  work: [
    { key: 'arms', label: 'R7 robot arms', activity: 'kit_build', base: 44, step: 3 },
    { key: 'crates', label: 'Crates for shipping', activity: 'other', base: 40, step: 4 },
  ],
  signals: [
    {
      key: 'pacific-fab',
      title: 'Pacific Fab line expansion',
      inDays: 30,
      peoplePerDay: '4',
      note: 'Won in the CRM last week. Ten arms a week from mid January.',
    },
    {
      key: 'delta-labs',
      title: 'Delta Labs pilot cells',
      inDays: 45,
      peoplePerDay: '2',
      note: 'Won in the CRM. Two pilot cells, then a rollout.',
    },
  ],
};

export const CREW_ONLY_PLAN: SmallOrgPlan = {
  slug: 'crew-only',
  site: { code: 'MAIN', name: 'Main plant', timezone: 'America/Chicago', preset: 'federal' },
  areas: [
    { code: 'LINE1', name: 'Line 1' },
    { code: 'PACK', name: 'Packing' },
  ],
  classes: [{ code: 'EMP', name: 'Employee', kind: 'employee', isDefault: true }],
  agency: null,
  template: { code: 'FIRST', name: 'First', startTime: '07:00', endTime: '15:30', weekdays: [1, 2, 3, 4, 5] },
  peopleBy: 'import',
  people: crewOnlyPeople(),
  roles: [
    { email: 'owner@crew-only.example', role: 'owner' },
    { email: 'floor@crew-only.example', role: 'supervisor' },
  ],
  exportLastWeek: false,
  openSlots: 0,
  punches: {
    lateMinutes: 14,
    missingOutYesterday: true,
    longDay: false,
    saturdayAfter40: false,
    mealMissed: false,
    mealShort: false,
  },
  timeOff: { approved: 0, pending: 1 },
  certs: [{ code: 'FORKLIFT', name: 'Forklift', validMonths: 36, cardRequired: false }],
  cardEvery: 4,
  endingInDays: null,
  paces: [{ activity: 'kit_build', unitLabel: 'cases', pace: '40', note: 'Hand packed cases, one line.' }],
  work: [
    {
      key: 'cases',
      label: 'Granola cases for Fair Market',
      activity: 'kit_build',
      base: 2400,
      step: 120,
      setupHours: '1',
    },
  ],
  signals: [],
};

export const SMALL_ORG_PLANS: Readonly<Record<SmallOrgSlug, SmallOrgPlan>> = {
  'northwind-robotics': NORTHWIND_PLAN,
  'crew-only': CREW_ONLY_PLAN,
};
