import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { effective } from '../scripts/effective';
for (const [app, data] of Object.entries(effective()))
  it(app + ' agrees with the pre-migration access snapshot', () => {
    expect(data).toEqual(JSON.parse(readFileSync('test/golden/' + app + '.json', 'utf8')));
  });
