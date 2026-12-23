import type { MockRequest } from './ci-mock';

export function ledgerMock({ url, email, org, init, records }: MockRequest): Response {
  if (init.method !== 'GET') throw Error('Unexpected Ledger method');
  const kitstak = /^ledger-(owner|admin|bookkeeper|viewer|approver|submitter)@example\.test$/.exec(
    email,
  )?.[1];
  const role =
    kitstak ??
    (email === 'maya@northwind-robotics.example'
      ? 'owner'
      : email === 'lucas@northwind-robotics.example'
        ? 'submitter'
        : undefined);
  if (!role) throw Error('Unexpected Ledger identity');
  const money = ['owner', 'admin', 'bookkeeper', 'viewer'].includes(role);
  const fail = (status: 403 | 404) =>
    Response.json({ error: { code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND' } }, { status });
  const ok = (data: unknown) => Response.json({ data });
  const path = url.pathname + url.search;
  switch (path) {
    case '/api/v1/me':
      return ok({
        user: { email },
        org: { id: org },
        role,
        rights: money ? ['money:read'] : ['expense:submit'],
        seesBalances: money,
      });
    case '/api/v1/invoices':
      return money ? ok({ rows: [], counts: {}, today: '2026-11-01' }) : fail(403);
    case '/api/v1/invoices/' + records.invoiceId:
      if (!money) return fail(403);
      return kitstak ? ok({ doc: { id: records.invoiceId } }) : fail(404);
    case '/api/v1/invoices/' + records.missingInvoiceId:
      return fail(money ? 404 : 403);
    case '/api/v1/expenses':
    case '/api/v1/expenses?tab=all':
      return ok({
        rows: [],
        counts: {},
        reach: money ? 'all' : role === 'approver' ? 'queue' : 'own',
        tabs: money ? ['mine', 'all'] : ['mine'],
      });
    case '/api/v1/expenses/' + records.missingExpenseId:
      return fail(404);
    case '/api/v1/customers/code-suggestion?name=Fixture':
      return ['owner', 'admin', 'bookkeeper'].includes(role) ? ok({ code: 'FIX' }) : fail(403);
    case '/api/v1/attachments/' + records.missingAttachmentId:
      return fail(404);
    case '/api/v1/import/' + records.missingImportBatchId + '/errors.csv':
      return fail(['owner', 'admin', 'bookkeeper'].includes(role) ? 404 : 403);
    case '/api/v1/customers/' + records.missingCustomerId + '/statement':
    case '/api/v1/customers/' + records.missingCustomerId + '/panel':
    case '/api/v1/vendors/' + records.missingVendorId + '/panel':
    case '/api/v1/invoices/' + records.missingInvoiceId + '/pdf':
    case '/api/v1/estimates/' + records.missingEstimateId + '/pdf':
      return fail(money ? 404 : 403);
    case '/api/v1/export/everything.zip':
      return money
        ? new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
            headers: { 'content-type': 'application/zip' },
          })
        : fail(403);
    case '/api/v1/export/customers.csv':
    case '/api/v1/reports/trial-balance.csv':
      return money ? new Response('private csv', { headers: { 'content-type': 'text/csv' } }) : fail(403);
    default:
      throw Error('Unexpected Ledger read');
  }
}
