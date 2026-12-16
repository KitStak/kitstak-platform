import type { MockRequest } from './ci-mock';

export function wmsExtraMock({ url, email, org, init }: MockRequest): Response {
  if (init.method !== 'GET' || init.body || url.search || new Headers(init.headers).get('x-org-id') !== org)
    throw Error('Invalid WMS grid request');
  const alias =
    email === 'maya@northwind-robotics.example'
      ? 'unprovisioned'
      : /^warehouse-(owner|manager|viewer|operator|client)@example\.test$/.exec(email)?.[1];
  if (!alias) throw Error('Unexpected WMS identity');
  const deny = () => Response.json({ success: false, code: 'FORBIDDEN', error: 'Denied' }, { status: 403 });
  const list = () =>
    alias === 'unprovisioned' ? deny() : Response.json({ success: true, data: [{ id: 'row' }] });
  switch (url.pathname) {
    case '/api/screen-configs':
      return alias === 'owner' || alias === 'manager' ? list() : deny();
    case '/api/vas-operations':
      return alias === 'owner' || alias === 'manager' || alias === 'viewer' ? list() : deny();
    case '/api/customers':
    case '/api/job-types':
    case '/api/rate-shopping-presets':
    case '/api/retailers':
      return alias === 'client' ? deny() : list();
    case '/api/allocation-exceptions':
    case '/api/counts':
    case '/api/end-of-day':
    case '/api/inventory/by-location':
    case '/api/lp-numbers':
    case '/api/lp-types':
    case '/api/mobile-carts':
    case '/api/putaway':
    case '/api/returns':
    case '/api/shipment-packages':
    case '/api/shipment-plans':
    case '/api/shortages':
    case '/api/waves':
    case '/api/work-orders':
      return list();
    default:
      throw Error('Unexpected WMS grid path');
  }
}
