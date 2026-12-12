/**
 * "Connected apps" on a WMS client with a view only sibling (CR-4, F-127): a linked app keeps its
 * chip, read only, and an app with nothing linked gets no prompt, because every prompt makes a
 * link or a record in that app. With every app view only and nothing linked, the row is empty and
 * the page hides it (no dead buttons).
 */
import { describe, expect, it } from 'vitest';
import { clientAppLinks } from './client-app-links';

const CLIENT = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Glow Co. LLC' };
const PROJECTS = {
  available: true,
  projectsUrl: 'https://projects.test',
  filteredUrl: 'https://projects.test/projects?customer=x',
};
const PULSE_URL = 'https://pulse.test';

describe('Connected apps with a view only sibling', () => {
  it('a view only app keeps its linked chips', () => {
    const links = clientAppLinks({
      client: CLIENT,
      crm: { available: true, readOnly: true, accounts: [{ name: 'Glow Co.', url: 'https://crm.test/a' }] },
      projects: { ...PROJECTS, readOnly: true, projects: [{ status: 'active' }] },
      pulse: {
        available: true,
        readOnly: true,
        pulseUrl: PULSE_URL,
        client: { name: 'Glow', url: `${PULSE_URL}/clients/c1` },
      },
    });
    expect(links.map((link) => [link.app, link.state])).toEqual([
      ['crm', 'linked'],
      ['projects', 'linked'],
      ['pulse', 'linked'],
    ]);
  });

  it('a view only app with nothing linked gets no prompt', () => {
    expect(
      clientAppLinks({
        client: CLIENT,
        crm: { available: true, readOnly: true, accounts: [] },
        projects: { ...PROJECTS, readOnly: true, projects: [] },
        pulse: { available: true, readOnly: true, pulseUrl: PULSE_URL, client: null },
      }),
    ).toEqual([]);
  });

  it('only the full apps prompt when the others are view only', () => {
    const links = clientAppLinks({
      client: CLIENT,
      crm: { available: true, readOnly: true, accounts: [] },
      projects: { ...PROJECTS, readOnly: false, projects: [] },
      pulse: { available: true, readOnly: true, pulseUrl: PULSE_URL, client: null },
    });
    expect(links.map((link) => [link.app, link.state, link.label])).toEqual([
      ['projects', 'prompt', 'Start a project'],
    ]);
  });
});
