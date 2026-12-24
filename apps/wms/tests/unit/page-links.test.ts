/** Every link to a page of the WMS written in a component opens a page or a route that exists (F-180). */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../../src');
const PUBLIC = path.resolve(__dirname, '../../public');
/** A quoted path after `href=`, `href:`, `return`, `push(`, `?` or `:`. */
const LINK = /(?:href(?:=\{?|: ?)|return |push\(|\? |: )(['"`])(\/[a-z][^'"`\n]*)\1/g;

const files = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .flatMap((entry) => (entry.isFile() ? [path.join(entry.parentPath, entry.name)] : []));

const routes = files(path.join(SRC, 'app'))
  .filter((file) => /^(page|route)\.tsx?$/.test(path.basename(file)))
  .map((file) =>
    path
      .relative(path.join(SRC, 'app'), path.dirname(file))
      .split(path.sep)
      .filter((part) => part && !/^\(.*\)$/.test(part)),
  );

/** A part filled in by code (`${...}`) matches any part of a route. */
function exists(link: string): boolean {
  const pathname = link.replace(/\$\{[^}]*\}/g, '*').split(/[?#]/)[0]!;
  if (fs.existsSync(path.join(PUBLIC, pathname))) return true;
  const parts = pathname.split('/').filter(Boolean);
  return routes.some((route) => {
    const rest = route.findIndex((part) => part.startsWith('[...') || part.startsWith('[[...'));
    const fixed = rest === -1 ? route : route.slice(0, rest);
    if (rest === -1 ? parts.length !== route.length : parts.length < rest) return false;
    return fixed.every((part, i) => part.startsWith('[') || parts[i]!.includes('*') || part === parts[i]);
  });
}

const links = files(path.join(SRC, 'components'))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file))
  .flatMap((file) =>
    [...fs.readFileSync(file, 'utf8').matchAll(LINK)].map((match) => ({
      file: path.relative(SRC, file),
      link: match[2]!,
    })),
  );

describe('links between WMS pages', () => {
  it('finds the links, and knows a page from a path with no page', () => {
    expect(links.length).toBeGreaterThan(100);
    expect(exists('/receiving?f.clientId=in:${c.id}')).toBe(true);
    expect(exists('/clients/${id}')).toBe(true);
    expect(exists('/purchase-orders?f.clientId=in:${c.id}')).toBe(false);
  });

  it('has no link to a page that does not exist', () => {
    expect(links.filter(({ link }) => !exists(link))).toEqual([]);
  });
});
