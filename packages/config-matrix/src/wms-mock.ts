import type { MockRequest } from './ci-mock';

// Independent of the manifest's expected statuses. Reject missing fixtures,
// unknown identities and unexpected routes instead of returning a default 200.
export function wmsMock({ url, email, org, init, records }: MockRequest): Response {
  const { pathname, search } = url;
  if (init.method !== 'GET' || init.body || new Headers(init.headers).get('x-org-id') !== org)
    throw Error('Invalid WMS read');
  if (search !== (pathname === '/api/orders' ? '?view=shipped' : '')) throw Error('Unexpected WMS query');
  const denied = (status: 403 | 404) =>
    Response.json(
      { success: false, code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', error: 'Denied' },
      { status },
    );
  const unprovisioned = email === 'maya@northwind-robotics.example';
  const ok = (data: unknown) => (unprovisioned ? denied(403) : Response.json({ success: true, data }));
  const alias = /^warehouse-(owner|manager|viewer|operator|client)@example\.test$/.exec(email)?.[1];
  if (!alias && !unprovisioned) throw Error('Unexpected WMS identity');
  const both = alias === 'owner' || alias === 'manager';
  const { warehouseId, hiddenWarehouseId } = records;
  if (!warehouseId || !hiddenWarehouseId || warehouseId === hiddenWarehouseId)
    throw Error('Missing WMS warehouse fixtures');
  if (pathname === '/api/warehouses/' + warehouseId) return ok({ id: warehouseId });
  if (pathname === '/api/warehouses/' + hiddenWarehouseId)
    return unprovisioned ? denied(403) : both ? ok({ id: hiddenWarehouseId }) : denied(404);
  switch (pathname) {
    case '/api/warehouses':
      return ok((both ? [warehouseId, hiddenWarehouseId] : [warehouseId]).map((id) => ({ id })));
    case '/api/roles':
    case '/api/users':
      return both ? ok([{ id: 'row' }]) : denied(403);
    case '/api/carriers':
      return alias === 'client' ? denied(403) : ok([{ id: 'row' }]);
    case '/api/clients':
    case '/api/products':
    case '/api/locations':
    case '/api/inventory':
    case '/api/orders':
    case '/api/purchase-orders':
    case '/api/vendors':
    case '/api/receipts':
    case '/api/shipments':
      return ok([{ id: 'row' }]);
    default:
      throw Error('Unknown WMS path');
  }
}
