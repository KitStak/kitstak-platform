import { describe, expect, it, vi } from 'vitest';

vi.mock('./app-urls', () => ({
  appUrls: () => ({ crm: 'https://crm.kitstak.test', wms: 'https://wms.kitstak.test/' }),
}));

const { appOrigins, searchCorsHeaders, searchPreflight, withSearchCors } = await import('./cors');

const allowed = appOrigins({
  crm: 'https://crm.kitstak.test/',
  ledger: 'http://localhost:3500',
  broken: 'not a url',
});

describe('appOrigins', () => {
  it('keeps the origin of each app address and skips a bad one', () => {
    expect([...allowed].sort()).toEqual(['http://localhost:3500', 'https://crm.kitstak.test']);
  });
});

describe('searchCorsHeaders', () => {
  it('lets a KitStak app read the answer with its cookie', () => {
    expect(searchCorsHeaders('https://crm.kitstak.test', allowed)).toEqual({
      Vary: 'Origin',
      'Access-Control-Allow-Origin': 'https://crm.kitstak.test',
      'Access-Control-Allow-Credentials': 'true',
    });
  });

  it('gives any other site, or no origin, no access', () => {
    expect(searchCorsHeaders('https://evil.test', allowed)).toEqual({ Vary: 'Origin' });
    expect(searchCorsHeaders('https://crm.kitstak.test.evil.test', allowed)).toEqual({ Vary: 'Origin' });
    expect(searchCorsHeaders(null, allowed)).toEqual({ Vary: 'Origin' });
  });
});

describe('searchPreflight', () => {
  it('allows the JSON POST from a KitStak app', () => {
    const response = searchPreflight('http://localhost:3500', allowed);
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toBe('Content-Type');
  });

  it('allows nothing for another site', () => {
    const response = searchPreflight('https://evil.test', allowed);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-methods')).toBeNull();
  });
});

describe('withSearchCors', () => {
  it('adds the headers for the app origins from the environment', () => {
    const request = new Request('https://portal.test/api/search', {
      method: 'POST',
      headers: { origin: 'https://wms.kitstak.test' },
    });
    const response = withSearchCors(request, Response.json({ ok: true, results: [] }));
    expect(response.headers.get('access-control-allow-origin')).toBe('https://wms.kitstak.test');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
  });
});
