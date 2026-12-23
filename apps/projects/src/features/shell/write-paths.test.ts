/**
 * View only is told before a form opens (UX-05). A create screen opened by its address shows the
 * view only page, so every `new` screen under `src/app` has to be in the list, and the list names
 * no screen that is gone.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isWritePath } from '@kitstak/ui/view-only';
import { PROJECTS_WRITE_PATHS } from './write-paths';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../app');

/** Every page of the app as the path a person opens: route groups dropped, `[id]` as `id1`. */
function pageRoutes(dir: string, segments: readonly string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      const name = entry.name;
      if (name.startsWith('_') || name.startsWith('@') || name === 'api') return [];
      const segment = name.startsWith('(') ? [] : [name.replace(/^\[+\.*(.+?)\]+$/, '$11')];
      return pageRoutes(path.join(dir, name), [...segments, ...segment]);
    }
    return entry.name === 'page.tsx' ? [`/${segments.join('/')}`] : [];
  });
}

const routes = pageRoutes(appDir);

describe('PROJECTS_WRITE_PATHS', () => {
  it('covers every create screen of the app', () => {
    const createScreens = routes.filter((route) => route.endsWith('/new'));
    expect(createScreens.length).toBeGreaterThan(0);
    for (const route of createScreens) expect(isWritePath(route, PROJECTS_WRITE_PATHS), route).toBe(true);
  });

  it('names no screen that is gone', () => {
    for (const pattern of PROJECTS_WRITE_PATHS) {
      expect(
        routes.some((route) => isWritePath(route, [pattern])),
        String(pattern),
      ).toBe(true);
    }
  });

  it('leaves the pages a person only reads alone', () => {
    expect(isWritePath('/', PROJECTS_WRITE_PATHS)).toBe(false);
  });
});
