/**
 * DYN-16: a door to quick add that names no project opens the form only for a person who has a
 * project to add to. Everyone else is told why.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { hasTaskPlace } from './create-menu';
import { NO_TASK_PLACE, requestTaskQuickAdd } from './quick-add-doors';

describe('requestTaskQuickAdd', () => {
  it('opens the form for a person with a project to add to', () => {
    const open = vi.fn();
    const tell = vi.fn();
    expect(requestTaskQuickAdd(true, open, tell)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(tell).not.toHaveBeenCalled();
  });

  it('tells a person with no project to add to why, and opens nothing', () => {
    const open = vi.fn();
    const tell = vi.fn();
    expect(requestTaskQuickAdd(false, open, tell)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(tell).toHaveBeenCalledWith(NO_TASK_PLACE.title, NO_TASK_PLACE.detail);
  });

  it('follows the rule of the create menu: a viewer of every project has no place', () => {
    const open = vi.fn();
    const viewerOnly = [{ role: 'viewer' }, { role: 'commenter' }, { role: 'owner', archivedAt: 'x' }];
    requestTaskQuickAdd(hasTaskPlace(viewerOnly), open, vi.fn());
    expect(open).not.toHaveBeenCalled();
    requestTaskQuickAdd(hasTaskPlace([...viewerOnly, { role: 'editor' }]), open, vi.fn());
    expect(open).toHaveBeenCalledTimes(1);
  });
});

/**
 * The wiring: a file that opens quick add without naming a project has to ask quick-add-doors.ts
 * first. A call that passes `projectId` comes from a place drawn only where the person can add.
 */
describe('every door that names no project', () => {
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(full);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });

  /** The argument text of each `openQuickAdd(...)` call in real code, comments left out. */
  function quickAddCalls(source: string): string[] {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const calls: string[] = [];
    for (const match of code.matchAll(/openQuickAdd\(/g)) {
      let depth = 1;
      let end = match.index + match[0].length;
      while (depth > 0 && end < code.length) {
        if (code[end] === '(') depth += 1;
        else if (code[end] === ')') depth -= 1;
        end += 1;
      }
      calls.push(code.slice(match.index + match[0].length, end - 1));
    }
    return calls;
  }

  // The store declares and defines openQuickAdd; it opens nothing by itself.
  const doors = sourceFiles(srcDir)
    .filter((file) => !file.endsWith(path.join('shell', 'store.ts')))
    .filter((file) => quickAddCalls(readFileSync(file, 'utf8')).some((args) => !args.includes('projectId')))
    .map((file) => path.relative(srcDir, file).split(path.sep).join('/'));

  it('is found by this test', () => {
    expect(doors).toEqual(
      expect.arrayContaining([
        'features/command/command-palette.tsx',
        'features/home/getting-started.tsx',
        'features/home/home-view.tsx',
        'features/my-work/my-work-view.tsx',
        'features/shell/top-bar.tsx',
        'features/shell/use-shell-hotkeys.ts',
      ]),
    );
  });

  it.each(doors)('%s asks quick-add-doors first', (file) => {
    expect(readFileSync(path.join(srcDir, file), 'utf8')).toMatch(
      /from '(@\/features\/shell|\.)\/quick-add-doors'/,
    );
  });
});
