import type { MockRequest } from './ci-mock';

export function pulseMock({ url, email, records }: MockRequest): Response {
  const roles: Record<string, string> = {
    maya: 'owner',
    daniel: 'admin',
    sofia: 'manager',
    hannah: 'supervisor',
    aisha: 'viewer',
    lucas: 'none',
  };
  const pulseRole = roles[email.split('@')[0]!];
  if (!pulseRole) throw Error('Unexpected Pulse account');
  const seesMoney = ['owner', 'admin', 'manager', 'viewer'].includes(pulseRole);
  const seesWages = ['owner', 'admin'].includes(pulseRole);
  const path = url.pathname + url.search;
  const ok = (data: unknown) => Response.json({ data });
  const forbidden = () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
  if (path === '/api/v1/me') return ok({ pulseRole, seesMoney, seesWages });
  if (pulseRole === 'none') return forbidden();
  const job = {
    id: records.jobId,
    moneyHidden: !seesMoney,
    unitPrice: seesMoney ? '2.50' : null,
    fixedPriceCents: null,
    billRateCents: null,
    materialCostPerUnit: null,
    targetMarginBp: seesMoney ? 100 : null,
  };
  const burden = seesWages ? 10 : null;
  const overhead = seesWages ? 10 : null;
  switch (path) {
    case '/api/v1/jobs':
      return ok([job]);
    case '/api/v1/jobs/' + records.jobId:
      return ok(job);
    case '/api/v1/jobs/' + records.missingJobId:
      return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
    case '/api/v1/settings':
      return ok({
        currency: 'USD',
        defaultPayrollTaxBp: burden,
        defaultBenefitsBp: burden,
        defaultOtherBurdenBp: burden,
        defaultOverheadPerHourCents: overhead,
      });
    case '/api/v1/labor-rates':
      return seesMoney
        ? ok([
            {
              id: 'rate',
              wagesHidden: !seesWages,
              moneyHidden: false,
              wageCents: seesWages ? 2000 : null,
              payrollTaxBp: burden,
              benefitsBp: burden,
              otherBurdenBp: burden,
              overheadPerHourCents: overhead,
            },
          ])
        : forbidden();
    case '/api/v1/roles':
      return seesWages ? ok([{ id: 'member' }]) : forbidden();
    case '/api/v1/clients?deleted=1':
      return ['owner', 'admin', 'manager'].includes(pulseRole) ? ok([]) : forbidden();
    case '/api/v1/sites':
    case '/api/v1/people':
    case '/api/v1/job-types':
    case '/api/v1/clients':
      return ok([{ id: 'sample' }]);
    default:
      throw Error('Unexpected Pulse route');
  }
}
