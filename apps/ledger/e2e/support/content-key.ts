/**
 * A hash of what is on disk under some paths of the repo, by git blob id: tracked files as git has
 * them, changed and untracked ones hashed from disk. Committing a change does not change the key;
 * editing a file does. serve.ts keys a production build with it, global-setup.ts the seed snapshot.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

function git(args: readonly string[], input?: string): string {
  // stderr dropped: line ending warnings only.
  return execFileSync('git', [...args], {
    cwd: REPO_ROOT,
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
  }).toString();
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter(Boolean);

/** `pathspecs` are git pathspecs relative to the repo root, excludes included (`:(exclude)apps/web`). */
export function contentKey(pathspecs: readonly string[]): string {
  const blobs = new Map<string, string>();
  for (const entry of lines(git(['ls-files', '-s', '--', ...pathspecs]))) {
    const [meta, file] = entry.split('\t');
    blobs.set(file!, meta!.split(' ')[1]!);
  }
  const changed = [
    ...lines(git(['diff', '--name-only', '--', ...pathspecs])),
    ...lines(git(['ls-files', '--others', '--exclude-standard', '--', ...pathspecs])),
  ];
  const present = changed.filter((file) => existsSync(path.join(REPO_ROOT, file)));
  const ids = present.length > 0 ? lines(git(['hash-object', '--stdin-paths'], present.join('\n'))) : [];
  for (const file of changed) blobs.set(file, ids[present.indexOf(file)] ?? 'deleted');
  const hash = createHash('sha256');
  for (const [file, id] of [...blobs].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${file} ${id}\n`);
  return hash.digest('hex');
}
