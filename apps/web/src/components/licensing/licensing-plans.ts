/**
 * What each combination of products adds, for the "turn them on" section on the home page.
 * Cross-app lines describe what the apps' code does today: the Projects ↔ CRM/WMS lines come from
 * the Projects app's record triggers and automation catalogue (see src/generated/projects).
 * Plans without Pulse are written out one by one; plans with Pulse are composed from them below.
 * Crew and Ledger are added on top of whatever the other four make, with the lines from the "On the
 * stack" section of their own pages (components/crew/crew-content.ts, ledger/ledger-content.ts).
 */
import { PROJECTS_CATALOG } from '@/generated/projects/catalog';
import type { Stack } from '../site-links';

export interface Plan {
  readonly title: string;
  readonly body: string;
  readonly included: readonly string[];
}

const SHARED = ['One sign-in across apps', 'Shared customers and items', 'One admin portal and billing'];

const recordTrigger = (kind: string): string =>
  PROJECTS_CATALOG.recordTriggers.find((r) => r.kind === kind)?.title ?? kind;

const CRM_PROJECTS = [recordTrigger('crm_deal_won'), 'Tasks linked to deals and accounts'];
const WMS_PROJECTS = [recordTrigger('wms_receipt_discrepancy'), 'Order numbers in a task become links'];

const PLANS: Readonly<Record<string, Plan>> = {
  crm: {
    title: 'CRM on its own',
    body: 'Run accounts, pipelines and follow-ups. Add the warehouse or Projects later and your customers are already there.',
    included: [...SHARED, 'Boards, automations, dashboards'],
  },
  wms: {
    title: 'WMS on its own',
    body: 'Run receiving, inventory, orders and shipping. Add the CRM or Projects later and your clients carry over.',
    included: [...SHARED, 'Locations, counts, packing, returns'],
  },
  projects: {
    title: 'Projects on its own',
    body: 'Plan and run the work: tasks, timelines, workload and automations. Add the CRM or the WMS and tasks can point at the deals and orders they are for.',
    included: [...SHARED, 'Six views, cycles, goals, templates'],
  },
  'crm,wms': {
    title: 'CRM and WMS',
    body: 'Sales and the warehouse work from the same customers and orders. A won deal can become an order without anyone retyping it.',
    included: [...SHARED, 'Deals flow into orders', 'Inventory visible on the account'],
  },
  'crm,projects': {
    title: 'CRM and Projects',
    body: 'The work a deal creates is planned next to the deal. When it is won, the delivery project starts itself.',
    included: [...SHARED, ...CRM_PROJECTS],
  },
  'wms,projects': {
    title: 'WMS and Projects',
    body: 'Problems on the floor turn into tasks with an owner and a date, linked to the receipt, order or count they came from.',
    included: [...SHARED, ...WMS_PROJECTS],
  },
  'crm,wms,projects': {
    title: 'The whole stack',
    body: 'Sales, the warehouse and the work between them share one customer list. A project for a customer shows their deal stage and what the warehouse sees.',
    included: [
      ...SHARED,
      'Deals flow into orders',
      recordTrigger('crm_deal_won'),
      recordTrigger('wms_receipt_discrepancy'),
    ],
  },
};

/*
 * Pulse lines follow docs/pulse/SPEC.md section 8 (what Pulse pulls in from each app and what it
 * shows back) and the wording of the Connected apps screen in Pulse settings. Pulse copies rows and
 * never changes CRM or WMS data, so the wording stays at "pulls in" and "comes in".
 */
/** The two apps layered on top of the first four: Crew for the people, Ledger for the money. */
type Layered = 'crew' | 'ledger';
const LAYERED: readonly Layered[] = ['crew', 'ledger'];
const isLayered = (id: Stack[number]): id is Layered => (LAYERED as readonly string[]).includes(id);

type Sibling = Exclude<Stack[number], 'pulse' | Layered>;

const SIBLING_NAME: Readonly<Record<Sibling, string>> = { crm: 'CRM', wms: 'WMS', projects: 'Projects' };

const PULSE_ALONE: Plan = {
  title: 'Pulse on its own',
  body: 'See what each job earned and what it cost. Type your numbers or bring them in by CSV. Add the CRM, the WMS or Projects later and they link up.',
  included: [
    'One sign-in across apps',
    'One admin portal and billing',
    'Profit by job, client and extra service',
    'CSV in and out for every kind of data',
  ],
};

const PULSE_WITH: Readonly<
  Record<Sibling, { readonly body: string; readonly pulls: string; readonly line: string }>
> = {
  crm: {
    body: 'A won deal can become a job. Its name, account and value fill in the new job, and the value becomes the quote. The deal shows the profit on its jobs.',
    pulls: 'won deals',
    line: 'Create a job from a won deal',
  },
  wms: {
    body: 'Link a work order to a job and the kits built on it come in as units for that day. You add the people and the hours, and the work order shows the job profit.',
    pulls: 'work orders',
    line: 'Work orders linked to jobs',
  },
  projects: {
    body: 'Link a job to a project and the time logged there can count as labor hours on the job. An alert in Pulse can become a task in Projects.',
    pulls: 'project time',
    line: 'Project time counts as labor hours',
  },
};

function joinWords(words: readonly string[]): string {
  return words.length <= 2 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** Pulse stacked with one or more of the other apps: the plan for those apps plus what Pulse links to. */
function pulsePlan(siblings: readonly Sibling[]): Plan {
  const base = PLANS[siblings.join(',')]!;
  if (siblings.length === 1) {
    const link = PULSE_WITH[siblings[0]!];
    return {
      title: `${SIBLING_NAME[siblings[0]!]} and Pulse`,
      body: link.body,
      included: [...base.included, link.line, 'Job profit shown in both apps'],
    };
  }
  const isWhole = siblings.length === 3;
  const pulls = joinWords(siblings.map((id) => PULSE_WITH[id].pulls));
  return {
    title: isWhole ? 'The whole stack' : `${siblings.map((id) => SIBLING_NAME[id]).join(', ')} and Pulse`,
    body: `${isWhole ? 'Sales, the warehouse, the work between them and the profit on every job, with one sign-in. ' : ''}Pulse pulls in ${pulls}, and shows job profit on the screens your team already uses.`,
    included: [
      ...base.included,
      'Jobs in Pulse linked to the deal, order or project they came from',
      'Job profit shown in every app',
    ],
  };
}

/** The plan for the CRM, the WMS, Projects and Pulse, without Crew or Ledger. */
function corePlan(stack: readonly Exclude<Stack[number], Layered>[]): Plan {
  if (stack.includes('pulse')) {
    const siblings = stack.filter((id): id is Sibling => id !== 'pulse');
    return siblings.length === 0 ? PULSE_ALONE : pulsePlan(siblings);
  }
  return PLANS[stack.join(',')] ?? PLANS['crm,wms,projects']!;
}

const LAYERED_ALONE: Readonly<Record<Layered, Plan>> = {
  crew: {
    title: 'Crew on its own',
    body: 'Schedule the floor, clock people in at a kiosk by the door, and track attendance and skills. Add the WMS or Projects later and they link up.',
    included: [...SHARED, 'Shifts, time clock, attendance, skills', 'Hours out to payroll'],
  },
  ledger: {
    title: 'Ledger on its own',
    body: 'Send invoices, collect what you are owed, pay your bills and close the month. Add the WMS or the CRM later and they link up.',
    included: [
      ...SHARED,
      'Invoices, collections, bills, expenses',
      'Bank reconciliation and month-end close',
    ],
  },
};

const CREW_AND_LEDGER: Plan = {
  title: 'Crew and Ledger',
  body: 'The people and the money on one sign-in. Ledger checks each temp agency bill against the hours Crew recorded.',
  included: [
    ...SHARED,
    'Shifts, time clock, attendance, skills',
    'Invoices, collections, bills, expenses',
    'Temp agency bills checked against Crew hours',
  ],
};

/** What Crew or Ledger adds when it joins another app. Keyed by that other app. */
const LAYERED_WITH: Readonly<Record<Layered, Partial<Record<Stack[number], string>>>> = {
  crew: {
    pulse: 'Approved hours from Crew go to Pulse',
    wms: 'WMS tasks skip people who are out or not certified',
    projects: 'Planned units feed the Crew labor plan',
    ledger: 'Temp agency bills checked against Crew hours',
  },
  ledger: {
    wms: 'WMS bill lines become draft invoices',
    pulse: 'Invoices and bills flow into Pulse',
    crm: 'Balance and days past due on the account',
    projects: 'Collection follow ups become tasks',
  },
};

const SHORT_NAME: Readonly<Record<Stack[number], string>> = {
  crm: 'CRM',
  wms: 'WMS',
  projects: 'Projects',
  pulse: 'Pulse',
  crew: 'Crew',
  ledger: 'Ledger',
};

/** The other four apps' plan with Crew, Ledger or both on top. */
function layeredPlan(base: Plan, stack: Stack, layered: readonly Layered[], isWhole: boolean): Plan {
  const lines = layered.flatMap((app) =>
    stack
      .filter((id) => id !== app)
      .map((id) => LAYERED_WITH[app][id])
      .filter((line): line is string => Boolean(line)),
  );
  const names = joinWords(layered.map((id) => SHORT_NAME[id]));
  return {
    title: isWhole ? 'The whole stack' : joinWords(stack.map((id) => SHORT_NAME[id])),
    body: isWhole
      ? 'Sales, the warehouse, the work, the profit on every job, the people and the money, with one sign-in.'
      : `${base.body} ${names} ${layered.length === 1 ? 'joins' : 'join'} the same sign-in and customers.`,
    included: [...new Set([...base.included, ...lines])],
  };
}

export function planFor(stack: Stack): Plan {
  const layered = stack.filter(isLayered);
  const core = stack.filter((id): id is Exclude<Stack[number], Layered> => !isLayered(id));
  if (layered.length === 0) return corePlan(core);
  if (core.length === 0) return layered.length === 2 ? CREW_AND_LEDGER : LAYERED_ALONE[layered[0]!];
  const isWhole = stack.length === 6;
  return layeredPlan(corePlan(core), stack, layered, isWhole);
}
