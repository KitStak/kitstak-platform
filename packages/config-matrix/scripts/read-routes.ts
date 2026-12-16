/** Reviewed read-only API paths, shared with the protected Preview runner. */
export const reads = {
  crm: '/api/v1/boards',
  projects: '/api/v1/projects',
  pulse: '/api/v1/jobs',
  crew: '/api/v1/me',
  ledger: '/api/v1/invoices',
} as const;
