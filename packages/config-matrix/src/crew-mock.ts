import type { MockRequest } from './ci-mock';

// Independent of the route and scenario tables. Unknown identities, methods,
// records and paths must fail the test instead of returning a generic success.
const roles = new Map([
  ['maya', 'owner'],
  ['daniel', 'supervisor'],
  ['ethan', 'lead'],
  ['sofia', 'none'],
  ['liam', 'none'],
  ['hannah', 'admin'],
  ['lucas', 'none'],
  ['aisha', 'none'],
  ['crew-supervisor', 'supervisor'],
  ['crew-payroll', 'payroll'],
  ['crew-viewer', 'viewer'],
]);

export function crewMock({ url, email, org, init, records }: MockRequest): Response {
  const alias = email.split('@')[0]!;
  const role = roles.get(alias);
  const kitstak = alias.startsWith('crew-');
  if (
    !role ||
    init.method !== 'GET' ||
    email !== alias + (kitstak ? '@example.test' : '@northwind-robotics.example')
  )
    throw Error('Unexpected Crew request');
  const deny = () => Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 });
  const absent = () => Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  const ok = (data: unknown) => Response.json({ data });
  const site = { id: 'site' };
  const dates = Array.from({ length: 7 }, (_, i) => '2026-10-0' + (i + 1));
  const canSeeTime = ['owner', 'admin', 'supervisor', 'lead', 'payroll'].includes(role);
  switch (url.pathname) {
    case '/api/v1/files/' + records.missingFileId:
      return absent();
    case '/api/v1/payroll/' + records.missingPayrollId + '.csv':
      return ['owner', 'admin', 'payroll'].includes(role) ? absent() : deny();
    case '/api/v1/import/' + records.missingBatchId + '/errors.csv':
      return ['owner', 'admin', 'payroll', 'supervisor'].includes(role) ? absent() : deny();
    case '/api/v1/people/' + records.hiddenPersonId + '/panel':
      if (!kitstak || role !== 'supervisor') throw Error('Unexpected Crew person panel');
      return absent();
    case '/api/v1/people/' + (kitstak ? records.visiblePersonId : records.personId) + '/panel': {
      const id = kitstak ? records.visiblePersonId : records.personId;
      return role === 'none'
        ? deny()
        : ok({
            subject: { kind: 'employee', name: 'Demo' },
            sections: [
              { id: 'core.employee.overview', content: { facts: [] } },
              {
                id: 'crew.employee.schedule',
                content: { href: '/people/' + id + '?tab=schedule', facts: [] },
              },
            ],
          });
    }
    case '/api/v1/agencies/' + records.missingAgencyId + '/panel':
      return ['owner', 'admin', 'payroll', 'supervisor'].includes(role) ? absent() : deny();
    case '/api/v1/me':
      return ok({
        user: { email },
        org: { id: org },
        crewRole: role,
        siteIds: role === 'supervisor' ? [site.id] : null,
        canSeePay: ['owner', 'admin', 'payroll'].includes(role),
        canSeePrivate: ['owner', 'admin', 'payroll', 'supervisor'].includes(role),
      });
    case '/api/v1/notifications':
      return ok({ items: [], unread: 0 });
    case '/api/v1/schedule':
      return role === 'none'
        ? deny()
        : ok({
            site,
            sites: [site],
            dates,
            weekStart: dates[0],
            canPublish: role !== 'viewer' && role !== 'lead',
            shifts: [],
          });
    case '/api/v1/time/week':
      return canSeeTime
        ? ok({
            site,
            sites: [site],
            rows: [],
            weekDates: dates,
            weekStart: dates[0],
            readOnly: role === 'lead',
          })
        : deny();
    case '/api/v1/time/person': {
      const id = url.searchParams.get('person');
      if (kitstak && id === records.hiddenPersonId && role === 'supervisor') return deny();
      if (!id || id !== (kitstak ? records.visiblePersonId : records.personId))
        throw Error('Unexpected Crew time card');
      return canSeeTime ? ok({ person: { id } }) : deny();
    }
    case '/api/v1/export/everything.zip':
      if (role === 'owner' || role === 'admin')
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          headers: { 'content-type': 'application/zip' },
        });
      return ['payroll', 'supervisor'].includes(role) ? deny() : absent();
    default:
      if (
        !/^\/api\/v1\/export\/(people|hours|skills|plan_inputs|attendance|punches|certifications)\.csv$/.test(
          url.pathname,
        )
      )
        throw Error('Unexpected Crew route');
      if (!['owner', 'admin', 'payroll', 'supervisor'].includes(role)) return deny();
      const header =
        url.pathname !== '/api/v1/export/people.csv'
          ? 'id,name'
          : role === 'supervisor'
            ? 'employee_number,first_name,last_name'
            : 'employee_number,first_name,last_name,pay_type,overtime_exempt,wage_per_hour,salary_per_year';
      return new Response(header + '\r\n', { headers: { 'content-type': 'text/csv; charset=utf-8' } });
  }
}
