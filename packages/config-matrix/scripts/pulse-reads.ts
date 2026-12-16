import type { Scenario } from './ci-paired';
import { reads } from './read-routes';

const get = (path: string, permission = 'pulse:read') => ({ app: 'pulse' as const, path, permission });
export const pulseReads = {
  'pulse.me': get('/api/v1/me', 'membership'),
  'pulse.jobs': get(reads.pulse),
  'pulse.job': get(reads.pulse + '/:id'),
  'pulse.clients': get('/api/v1/clients'),
  'pulse.clients-deleted': get('/api/v1/clients?deleted=1', 'pulse:read + job:manage'),
  'pulse.sites': get('/api/v1/sites'),
  'pulse.settings': get('/api/v1/settings'),
  'pulse.roles': get('/api/v1/roles', 'roles:manage'),
  'pulse.people': get('/api/v1/people'),
  'pulse.labor-rates': get('/api/v1/labor-rates', 'money:read'),
  'pulse.job-types': get('/api/v1/job-types'),
};

const participants = {
  maya: 'owner',
  daniel: 'admin',
  sofia: 'manager',
  hannah: 'supervisor',
  aisha: 'viewer',
  lucas: 'none',
} as const;

export const pulseScenarios: Scenario[] = Object.entries(participants).map(([alias, role]) => {
  const access = role === 'none' ? 403 : 200;
  const admin = role === 'owner' || role === 'admin';
  const scenario: Scenario = [
    { email: alias + '@northwind-robotics.example', slug: 'northwind-robotics' },
    role,
    ['pulse.me', 200],
    ['pulse.jobs', access],
    ['pulse.job', access, 'jobId'],
    ['pulse.job', role === 'none' ? 403 : 404, 'missingJobId'],
    ['pulse.clients', access],
    ['pulse.clients-deleted', admin || role === 'manager' ? 200 : 403],
    ['pulse.sites', access],
    ['pulse.settings', access],
    ['pulse.roles', admin ? 200 : 403],
    ['pulse.labor-rates', role === 'supervisor' ? 403 : access],
    ['pulse.job-types', access],
  ];
  // The guest people directory changes from 200 to 403 and awaits a separate access decision.
  if (role !== 'none') scenario.push(['pulse.people', 200]);
  return scenario;
});

function row(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === 'object' && !Array.isArray(data);
}

function validJob(data: unknown, money: boolean) {
  if (!row(data) || typeof data.id !== 'string' || data.moneyHidden !== !money) return false;
  // Price components can be unset even when a reader can see money.
  return (
    money ||
    ['unitPrice', 'fixedPriceCents', 'billRateCents', 'materialCostPerUnit', 'targetMarginBp'].every(
      (key) => data[key] === null,
    )
  );
}

export function validPulseRead(route: string, role: string, data: unknown): boolean {
  const money = role !== 'supervisor' && role !== 'none';
  const wages = role === 'owner' || role === 'admin';
  if (route === 'pulse.me')
    return row(data) && data.pulseRole === role && data.seesMoney === money && data.seesWages === wages;
  if (route === 'pulse.settings')
    return (
      row(data) &&
      typeof data.currency === 'string' &&
      [
        'defaultPayrollTaxBp',
        'defaultBenefitsBp',
        'defaultOtherBurdenBp',
        'defaultOverheadPerHourCents',
      ].every((key) => (wages ? data[key] != null : data[key] === null))
    );
  if (route === 'pulse.job') return validJob(data, money);
  if (!Array.isArray(data) || !data.every((item) => row(item) && typeof item.id === 'string')) return false;
  if (route === 'pulse.jobs') return data.length > 0 && data.every((job) => validJob(job, money));
  if (route === 'pulse.labor-rates')
    return (
      data.length > 0 &&
      data.every(
        (rate) =>
          rate.moneyHidden === false &&
          rate.wagesHidden === !wages &&
          ['wageCents', 'payrollTaxBp', 'benefitsBp', 'otherBurdenBp', 'overheadPerHourCents'].every((key) =>
            wages ? rate[key] != null : rate[key] === null,
          ),
      )
    );
  return Object.hasOwn(pulseReads, route);
}
