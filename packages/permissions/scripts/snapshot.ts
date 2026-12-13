import { writeFileSync } from 'node:fs';
import { effective } from './effective';
for (const [app, data] of Object.entries(effective()))
  writeFileSync('test/golden/' + app + '.json', JSON.stringify(data, null, 2) + '\n');
