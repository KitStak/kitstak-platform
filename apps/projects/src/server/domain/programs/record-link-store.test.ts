// F-165: a record link is saved through `storeRecordLink` only, which checks a CRM record first.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../../', import.meta.url));

/** The shared writer, a write to the table, or SQL that adds or repoints a row. */
const WRITES =
  /\blinkRecords\b|\.(?:insert|update)\(\s*(?:\w+\.)?recordLinks\b|\b(?:insert\s+into|update|merge\s+into)\s+core\.record_links\b/i;

it('saves a record link nowhere but in storeRecordLink', () => {
  const direct = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|\/seed\//.test(file))
    .filter((file) => WRITES.test(readFileSync(src + file, 'utf8')));
  expect(direct).toEqual(['server/domain/programs/record-link-store.ts']);
});
