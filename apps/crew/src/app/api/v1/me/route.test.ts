import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  siblingStates: vi.fn(),
  ledgerState: vi.fn(),
}));
vi.mock('@/server/http/api', () => ({
  apiRoute: (handler: (args: unknown) => unknown) => () =>
    handler({
      ctx: { orgId: 'org' },
      context: { user: {}, org: { id: 'org' } },
    }),
}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/domain/access', () => ({ crewAccessFor: async () => ({}) }));
vi.mock('@kitstak/crew-bridge', () => ({ crewAvailability: async () => ({ installed: true }) }));
vi.mock('@/server/integrations/sibling', () => m);

import { GET } from './route';

it('reports view-only connections, but keeps a locked Ledger off even when installed', async () => {
  const off = { state: 'not_on_plan' };
  m.siblingStates.mockResolvedValue({
    pulse: { state: 'connected', readOnly: true },
    crm: off,
    wms: off,
    projects: off,
  });
  m.ledgerState.mockResolvedValue(off);
  const data = await GET(new Request('https://crew.test/api/v1/me'), { params: Promise.resolve({}) });
  expect(data).toMatchObject({
    integrations: { pulse: true, ledger: false, crm: false, wms: false, projects: false },
  });
  expect(m.siblingStates).toHaveBeenCalledWith('org', 'read');
  expect(m.ledgerState).toHaveBeenCalledWith('org', 'read');
});
