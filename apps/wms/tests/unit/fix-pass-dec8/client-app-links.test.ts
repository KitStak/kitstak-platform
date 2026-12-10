/**
 * F-68: the WMS client showed only a Projects chip after linking, with no CRM or Pulse link and
 * nothing prompting the person to connect them. The "Connected apps" row now has a chip per linked
 * app and a prompt for each available app that is not linked yet.
 *
 * F-29: a new WMS client can start from a CRM account (its name filled in, linked on save).
 */
import { describe, expect, it } from 'vitest';
import { clientAppLinks } from '@/lib/client-app-links';
import { clientFormFromCrmAccount } from '@/lib/client-from-crm';
import { crmAccountUrl } from '@/server/crm/accounts';

const CLIENT = { id: '00000000-0000-4000-8000-0000000000c1', name: 'Glow Co. LLC' };
const PROJECTS = {
  available: true,
  projectsUrl: 'https://projects.kitstak.app',
  filteredUrl: 'https://projects.kitstak.app/projects?customer=x',
};
const PULSE_URL = 'https://pulse.kitstak.app';

describe('Connected apps on a WMS client (F-68)', () => {
  it('before any link: prompts for CRM, Projects and Pulse', () => {
    const links = clientAppLinks({
      client: CLIENT,
      crm: { available: true, accounts: [] },
      projects: { ...PROJECTS, projects: [] },
      pulse: { available: true, pulseUrl: PULSE_URL, client: null },
    });
    expect(links.map((link) => [link.app, link.state, link.label])).toEqual([
      ['crm', 'prompt', 'Link to CRM'],
      ['projects', 'prompt', 'Start a project'],
      ['pulse', 'prompt', 'Link to Pulse'],
    ]);
    const projects = links.find((link) => link.app === 'projects');
    expect(projects?.href).toBe(
      `https://projects.kitstak.app/projects/new?customer=${CLIENT.id}&name=Glow+Co.+LLC`,
    );
    const pulse = links.find((link) => link.app === 'pulse');
    expect(pulse?.href).toBe(`${PULSE_URL}/jobs/by-link?type=wms_client&id=${CLIENT.id}`);
  });

  it('after the Projects link only: a Projects chip, and still prompts for CRM and Pulse (the Dec 1 case)', () => {
    const links = clientAppLinks({
      client: CLIENT,
      crm: { available: true, accounts: [] },
      projects: { ...PROJECTS, projects: [{ archived: false, status: 'active' }] },
      pulse: { available: true, pulseUrl: PULSE_URL, client: null },
    });
    expect(links.filter((link) => link.state === 'linked').map((link) => [link.app, link.label])).toEqual([
      ['projects', '1 active project'],
    ]);
    expect(links.filter((link) => link.state === 'prompt').map((link) => link.app)).toEqual(['crm', 'pulse']);
  });

  it('when every app is linked: a chip each, no prompts', () => {
    const links = clientAppLinks({
      client: CLIENT,
      crm: {
        available: true,
        accounts: [{ name: 'Glow Co.', url: 'https://crm.kitstak.app/acme/boards/b?item=i' }],
      },
      projects: {
        ...PROJECTS,
        projects: [
          { archived: false, status: 'active' },
          { archived: false, status: 'active' },
        ],
      },
      pulse: {
        available: true,
        pulseUrl: PULSE_URL,
        client: { name: 'Glow Co.', url: `${PULSE_URL}/clients/p1` },
      },
    });
    expect(links.map((link) => [link.app, link.state, link.label])).toEqual([
      ['crm', 'linked', 'Glow Co.'],
      ['projects', 'linked', '2 active projects'],
      ['pulse', 'linked', 'Glow Co.'],
    ]);
    expect(links[0]?.href).toBe('https://crm.kitstak.app/acme/boards/b?item=i');
  });

  it('leaves out an app the organization or person cannot use', () => {
    expect(
      clientAppLinks({
        client: CLIENT,
        crm: { available: false, accounts: [] },
        projects: null,
        pulse: { available: false, pulseUrl: PULSE_URL, client: null },
      }),
    ).toEqual([]);
  });

  it('a CRM account link opens the account on its board', () => {
    expect(crmAccountUrl('https://crm.kitstak.app', 'glow co', 'b1', 'i1')).toBe(
      'https://crm.kitstak.app/glow%20co/boards/b1?item=i1',
    );
  });
});

describe('New client from a CRM account (F-29)', () => {
  it('fills the name and official name from the account, and keeps the rest', () => {
    const defaults = { name: '', officialName: '', code: '', currency: 'USD' };
    expect(clientFormFromCrmAccount(defaults, { name: '  Glow Co. LLC ' })).toEqual({
      name: 'Glow Co. LLC',
      officialName: 'Glow Co. LLC',
      code: '',
      currency: 'USD',
    });
  });

  it('a blank account name changes nothing', () => {
    const defaults = { name: '', officialName: '' };
    expect(clientFormFromCrmAccount(defaults, { name: ' ' })).toBe(defaults);
  });
});
