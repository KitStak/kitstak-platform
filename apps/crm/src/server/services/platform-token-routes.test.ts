/**
 * The frozen list of routes that accept platform API tokens. Reading the source (not the modules)
 * keeps this honest: adding `platformToken` anywhere fails here until the list is changed on purpose.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(process.cwd(), 'src/app/api');

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === 'route.ts' ? [full] : [];
  });
}

/** `METHOD route level` for every handler whose options set `platformToken`. */
function flagged(): string[] {
  return routeFiles(ROOT).flatMap((file) => {
    const source = readFileSync(file, 'utf8');
    const route = path.relative(ROOT, path.dirname(file)).split(path.sep).join('/');
    const handlers = source.split(/(?=export const (?:GET|POST|PUT|PATCH|DELETE) = )/).slice(1);
    return handlers.flatMap((handler) => {
      const method = /export const (\w+)/.exec(handler)?.[1] ?? '';
      const level = /platformToken:\s*\{\s*level:\s*'(read|write)'/.exec(handler)?.[1];
      if (handler.includes('platformToken:') && !level)
        throw new Error(`Unreadable platformToken in ${route}`);
      return level ? [`${method} ${route} ${level}`] : [];
    });
  });
}

describe('routes that accept platform API tokens', () => {
  it('is exactly this list', () => {
    expect(flagged().sort()).toEqual(
      [
        'GET v1/boards read',
        'GET v1/boards/[boardId] read',
        'GET v1/boards/[boardId]/columns read',
        'GET v1/boards/[boardId]/groups read',
        'GET v1/boards/[boardId]/items read',
        'GET v1/items/[itemId] read',
        'GET v1/items/[itemId]/subitems read',
        'GET v1/items/[itemId]/updates read',
        'GET v1/members read',
        'GET v1/platform-token read',
        'GET v1/workspaces read',
        'PATCH v1/items/[itemId] write',
        'POST v1/boards write',
        'POST v1/boards/[boardId]/columns write',
        'POST v1/boards/[boardId]/groups write',
        'POST v1/boards/[boardId]/items write',
        'POST v1/boards/[boardId]/items/bulk write',
        'POST v1/cells/boards/[boardId]/columns/[columnId]/labels write',
        'POST v1/items/[itemId]/lifecycle write',
        'POST v1/items/[itemId]/move write',
        'POST v1/items/[itemId]/subitems write',
        'POST v1/items/[itemId]/updates write',
      ].sort(),
    );
  });

  it('never includes a delete, and only GET is level read', () => {
    for (const entry of flagged()) {
      const [method, , level] = entry.split(' ');
      expect(method, entry).not.toBe('DELETE');
      expect(level, entry).toBe(method === 'GET' ? 'read' : 'write');
    }
  });
});
