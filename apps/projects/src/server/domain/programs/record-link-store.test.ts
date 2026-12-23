// F-165: a record link is saved through `storeRecordLink` only, which checks a CRM record first.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../../', import.meta.url));

it('saves a record link nowhere but in storeRecordLink', () => {
  const direct = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|\/seed\//.test(file))
    .filter((file) =>
      /\blinkRecords\b|insert into core\.record_links/i.test(readFileSync(src + file, 'utf8')),
    );
  expect(direct).toEqual(['server/domain/programs/record-link-store.ts']);
});
