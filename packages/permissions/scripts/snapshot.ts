import { writeFileSync } from 'node:fs';
import { effective } from './effective';
for (const [app, data] of Object.entries(effective()))
  writeFileSync(
    new URL('../test/golden/' + app + '.json', import.meta.url),
    JSON.stringify(data, null, 2) + '\n',
  );
