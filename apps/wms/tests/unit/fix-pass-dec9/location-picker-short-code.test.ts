/**
 * #15: the Build kits target location picker could not find "FG". The picker now searches from
 * the first character, and an exact code match is listed first so longer codes that merely
 * contain "fg" never push it past the result limit.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { LOCATION_MIN_CHARS } from '@/components/shared/entity-pickers';
import {
  PICKER_DEFAULT_LIMIT,
  pickerQuerySchema,
  runNamedPicker,
} from '@/server/repositories/platform-pickers';
import { createWorld, locationRow, type World } from '../foundation/domain/fixtures';

let w: World;
beforeEach(async () => {
  w = await createWorld();
});
afterEach(async () => await w.close());

const scope = () => ({ warehouseIds: [w.warehouseId], clientIds: [w.clientId, w.otherClientId] });

describe('#15 location picker and short codes', () => {
  it('searches locations from the first character', () => {
    expect(LOCATION_MIN_CHARS).toBe(1);
  });

  it('lists an exact code match first, even behind a full page of longer matches', async () => {
    const longer = Array.from(
      { length: PICKER_DEFAULT_LIMIT + 5 },
      (_, i) => `A-FG-${String(i).padStart(2, '0')}`,
    );
    await w.db
      .insert(schema.locations)
      .values([...longer, 'FGX-01', 'FG'].map((code) => locationRow(w.warehouseId, code)));
    const query = pickerQuerySchema.parse({ q: 'FG', warehouseId: w.warehouseId });
    const options = await runNamedPicker(w.db, 'locations', scope(), query, {});
    expect(options[0]?.label).toBe('FG');
    expect(options[1]?.label).toBe('FGX-01');
    expect(options).toHaveLength(PICKER_DEFAULT_LIMIT);
  });
});
