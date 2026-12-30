/** Printed records hold customer names and addresses, so the browser keeps no copy of them (CORE-14). */
import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

const user = vi.hoisted(() => ({ id: 'tester', orgId: 'org-1', tenantSchema: 'wms' }));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async () => 'full',
}));
vi.mock('@/server/api/db', () => ({
  getPlatformDb: () => ({}),
  getTenantDbFor: () => ({ transaction: (run: (tx: object) => unknown) => run({}) }),
}));
vi.mock('@/server/auth/session', () => ({
  getRequestSession: () => ({ ok: true, user }),
  readCookie: () => null,
}));
vi.mock('@/server/auth/context', () => ({
  buildAuthContext: () => ({ user, scope: {}, restrictions: [] }),
}));
vi.mock('@/server/auth/audit', () => ({ writeAudit: vi.fn() }));
vi.mock('@/server/auth/rate-limit', async (original) => ({
  ...(await original<typeof import('@/server/auth/rate-limit')>()),
  hitRateLimit: async () => ({ allowed: true, count: 1, remaining: 1, retryAfterSeconds: 0 }),
}));
vi.mock('@/server/auth/permissions', () => ({ allows: () => true, can: () => true }));
vi.mock('@/server/repositories/jobs-print', () => ({
  JOB_PRINT_DOCS: ['pick-list'],
  JOB_PRINT_TITLES: { 'pick-list': 'Pick list' },
  renderJobsPdf: async () => new TextEncoder().encode('%PDF-1.7'),
}));
vi.mock('@/server/repositories/printouts', () => ({
  getPrintout: async () => ({ name: 'Packing slip', typeKey: 'packing-slip', layout: {} }),
  previewPdf: async () => new TextEncoder().encode('%PDF-1.7'),
}));

const { GET: printJobs } = await import('@/app/api/jobs/print/route');
const { POST: render } = await import('@/app/api/printouts/[id]/render/route');

async function expectPrivatePdf(res: Response, fileName: RegExp) {
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-disposition')).toMatch(/^inline;/);
  expect(res.headers.get('content-disposition')).toMatch(fileName);
  expect(await res.text()).toBe('%PDF-1.7');
}

describe('printed records', () => {
  it('are not kept by the browser when they come from jobs', async () => {
    const req = new NextRequest('http://localhost/api/jobs/print?doc=pick-list&ids=a,b');
    await expectPrivatePdf(await printJobs(req, { params: Promise.resolve({}) }), /Pick.list\.pdf/);
  });

  it('are not kept by the browser when they come from a template', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const req = new NextRequest(`http://localhost/api/printouts/${id}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify({ orderIds: [] }),
    });
    await expectPrivatePdf(await render(req, { params: Promise.resolve({ id }) }), /Packing.slip\.pdf/);
  });
});
