import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrewAction } from '@/lib/permissions';

const state = vi.hoisted(() => ({ role: 'none', granted: [] as string[], asked: 0 }));

vi.mock('@/server/page', () => ({
  pageFor: async () => ({
    locked: false,
    ctx: {},
    access: { role: state.role },
    can: (action: CrewAction | 'self') => state.granted.includes(action),
  }),
}));
vi.mock('@/server/domain/people-search', () => ({
  PEOPLE_SEARCH_LIMIT: 20,
  findPeople: async () => {
    state.asked += 1;
    return [
      {
        id: 'p1',
        name: 'Ana Ortiz',
        number: 'C-0001',
        kind: 'employee',
        status: 'active',
        siteName: null,
        agencyName: null,
      },
    ];
  },
}));

const { default: SearchPage } = await import('@/app/(app)/search/page');
const show = async (q: string) =>
  renderToStaticMarkup(await SearchPage({ searchParams: Promise.resolve({ q }) }));

describe('Crew search follows the rights of the person (F-223)', () => {
  beforeEach(() => {
    state.role = 'none';
    state.granted = [];
    state.asked = 0;
  });

  it('finds people for a custom role that may read them', async () => {
    state.granted = ['crew:read'];
    expect(await show('ana')).toContain('Ana Ortiz');
  });

  it('lists the pages the rights open, not those of the standard role', async () => {
    state.role = 'viewer';
    state.granted = ['crew:read', 'import:run'];
    expect(await show('import')).toContain('href="/import"');
    state.role = 'admin';
    state.granted = ['crew:read'];
    expect(await show('import')).not.toContain('href="/import"');
  });

  it('asks for nobody without the right, whatever the standard role', async () => {
    state.role = 'owner';
    expect(await show('ana')).not.toContain('Ana Ortiz');
    expect(state.asked).toBe(0);
  });
});
