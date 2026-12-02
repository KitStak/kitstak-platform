/**
 * The rotating hints in the home page search box: questions a team could ask about its own work,
 * filled in with the organization's real customer and job type names ("How many Pick and pack jobs
 * did we run for Acme last year?"). They only suggest what the search will one day answer. Nothing
 * here runs a search yet; that comes with the search engine spec.
 */

/** Names from the organization's own data. Either list may be empty. */
export interface SearchHintNames {
  readonly customers: readonly string[];
  readonly jobTypes: readonly string[];
}

/** `{customer}` and `{jobType}` are filled in with a name from the organization. */
const BOTH_TEMPLATES: readonly string[] = [
  'How many {jobType} jobs did we run for {customer} last year?',
  'What was our margin on {jobType} for {customer} last month?',
  'How many {jobType} units did we finish for {customer} this week?',
];

const CUSTOMER_TEMPLATES: readonly string[] = [
  'How much did {customer} revenue grow since last month?',
  'What did we bill {customer} last quarter?',
  'Which {customer} orders shipped late this week?',
  'How much {customer} inventory is on hand today?',
];

const JOB_TYPE_TEMPLATES: readonly string[] = [
  'What was our margin on {jobType} last month?',
  'How many hours did {jobType} take this week?',
  'Which customer ordered the most {jobType} this year?',
];

/** For a team with no names yet, and to round out the list. */
export const GENERAL_HINTS: readonly string[] = [
  'Which customer grew the most this quarter?',
  'How many orders shipped yesterday?',
  'What was our most profitable job last month?',
  'Who has tasks due this week?',
  'Which deals are closing this month?',
];

/** How many hints one visit rotates through. */
export const HINT_COUNT = 8;
/** A name longer than this would push the hint past the box. */
const MAX_NAME_LENGTH = 28;

function usable(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    if (name.length === 0 || name.length > MAX_NAME_LENGTH || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function pick<T>(list: readonly T[], random: () => number): T | undefined {
  if (list.length === 0) return undefined;
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))];
}

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * The hints for one visit, in the order they show. Templates that need a name the organization
 * does not have are left out. `random` is a number in [0, 1) (Math.random by default), so a test
 * can choose what it gets.
 */
export function buildSearchHints(names: SearchHintNames, random: () => number = Math.random): readonly string[] {
  const customers = usable(names.customers);
  const jobTypes = usable(names.jobTypes);
  const templates = [
    ...(customers.length > 0 && jobTypes.length > 0 ? BOTH_TEMPLATES : []),
    ...(customers.length > 0 ? CUSTOMER_TEMPLATES : []),
    ...(jobTypes.length > 0 ? JOB_TYPE_TEMPLATES : []),
  ];
  const named = shuffled(templates, random).map((template) =>
    template.replace('{customer}', () => pick(customers, random) ?? '').replace('{jobType}', () => pick(jobTypes, random) ?? ''),
  );
  const hints = [...new Set(named)].slice(0, HINT_COUNT);
  const general = shuffled(GENERAL_HINTS, random).slice(0, HINT_COUNT - hints.length);
  return shuffled([...hints, ...general], random);
}
