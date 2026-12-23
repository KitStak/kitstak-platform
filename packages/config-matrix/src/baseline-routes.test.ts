/**
 * Every route the nightly role comparison reads must either exist at the pinned baseline or be
 * listed in `absentAtBaseline` (F-142, F-143). A read for a new route that is in neither fails
 * here, on the pull request, instead of in the nightly job.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { absentAtBaseline } from '../scripts/approved-http';
import { routes } from '../scripts/paired';

const handlers = readFileSync(new URL('./baseline-routes.txt', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => {
    const [app, path] = line.split(' ');
    return { app: app!, segments: path!.split('/') };
  });

// A [param] folder takes any one segment, file extension included.
function atBaseline(route: { app: string; path: string }) {
  const want = route.path.split('?')[0]!.split('/');
  return handlers.some(
    (h) =>
      h.app === route.app &&
      h.segments.length === want.length &&
      h.segments.every((segment, i) => segment === ':id' || segment === want[i]),
  );
}

describe('routes read by the role comparison and the pinned baseline', () => {
  it('reads the handler list of the pinned revision', () => {
    expect(handlers).toHaveLength(1057);
    expect(atBaseline({ app: 'crew', path: '/api/v1/payroll/abc.csv' })).toBe(true);
    expect(atBaseline({ app: 'ledger', path: '/api/v1/export/everything.zip' })).toBe(true);
    expect(atBaseline({ app: 'crew', path: '/api/v1/export/everything.zip' })).toBe(false);
    expect(atBaseline({ app: 'crew', path: '/api/v1/time/week/extra' })).toBe(false);
  });

  it('lists every compared route the baseline lacks as absent, and nothing else', () => {
    const lacking = Object.entries(routes)
      .filter(([, route]) => !atBaseline(route))
      .map(([name]) => name)
      .sort();
    expect(
      lacking,
      'A read for a route added after the pinned baseline needs an entry in absentAtBaseline (scripts/approved-http.ts)',
    ).toEqual(absentAtBaseline.map((r) => r.route).sort());
  });

  it('keeps each absent entry equal to its row in the route table', () => {
    for (const entry of absentAtBaseline) {
      const route: { app: string; path: string; permission: string; method?: string } = routes[entry.route];
      expect([route.app, route.path, route.permission, route.method]).toEqual([
        entry.app,
        entry.path,
        entry.permission,
        undefined,
      ]);
    }
  });
});
