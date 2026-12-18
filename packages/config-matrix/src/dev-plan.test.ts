import { it, expect } from 'vitest';
import { MODULES } from '@kitstak/entitlements';
import { RELEASE_SET } from './configurations';
import { localTarget, scenario } from './dev-plan';

const url = 'postgres://postgres:development@127.0.0.1:5544/kitstak';
it('only accepts a literal loopback seed URL with an explicit valid port and no connection overrides', () => {
  expect(localTarget({ DATABASE_URL: url })).toEqual({ url, database: 'kitstak' });
  expect(localTarget({ DATABASE_URL: url + '_screens' }).database).toBe('kitstak_screens');
  for (const value of [
    undefined,
    url + '?host=remote',
    url + '-prod',
    url + '#anything',
    url.replace('127.0.0.1', 'example.test'),
    url.replace(':5544', ':65536'),
    url.replace(':5544', ':0'),
  ]) {
    expect(() => localTarget({ DATABASE_URL: value })).toThrow();
  }
  for (const env of [{ VERCEL_ENV: 'preview' }, { VERCEL: '1' }, { NODE_ENV: 'production' }]) {
    expect(() => localTarget({ DATABASE_URL: url, ...env })).toThrow();
  }
});
it('maps every named matrix configuration and standalone app without accepting arbitrary organization names', () => {
  for (const { id, states } of RELEASE_SET) expect(scenario(['portal', id]).states).toEqual(states);
  for (const app of ['portal', ...MODULES]) {
    const { states, accounts } = scenario([app, 'standalone']);
    expect(MODULES.filter((m) => states[m] === 'F')).toEqual(app === 'portal' ? [] : [app]);
    expect(accounts.slug).toBe(app === 'ledger' || app === 'wms' ? 'kitstak' : 'northwind-robotics');
    expect(new Set([accounts.owner, accounts.viewer, accounts.custom]).size).toBe(3);
    expect(scenario([app, 'integrated']).states).toEqual(scenario(['portal', 'C-63']).states);
  }
  for (const invalid of [
    ['other', 'integrated'],
    ['portal', 'C-64'],
    ['crew', 'FLAVVT', 'extra'],
    ['ledger', 'active'],
    ['pulse', 'FA??VA'],
    [],
  ]) {
    expect(() => scenario(invalid)).toThrow();
  }
});
it('decodes mixed lifecycle states in the registry order', () => {
  expect(scenario(['portal', 'TEDPUC']).states).toEqual({
    crm: 'T',
    wms: 'E',
    projects: 'D',
    pulse: 'P',
    crew: 'U',
    ledger: 'C',
  });
});

it('tests each paid product alone in view-only mode', () => {
  for (const app of MODULES) {
    const { states } = scenario([app, 'standalone-view']);
    for (const product of MODULES) expect(states[product]).toBe(app === product ? 'V' : 'A');
  }
  expect(() => scenario(['portal', 'standalone-view'])).toThrow();
});
