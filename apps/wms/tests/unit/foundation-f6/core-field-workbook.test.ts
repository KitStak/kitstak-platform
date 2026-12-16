import { buildAuthContext } from '@/server/auth/context';
import { setupCore, setFields, revoke, restore } from '../foundation-f3/core-field-grants';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { queueExport, runExport } from '@/server/exports/runner';
import { authorizeFileRead } from '@/server/repositories/platform-files';
import { sessionUserFor, seededDb, tempStore, type SeededDb, type TempStore } from './fixtures';

// The session fixture uses a placeholder organization. Resolve the seeded
// membership before loading Core roles, as the signed-in route does.
async function authFor(t: SeededDb, id: string) {
  const user = await sessionUserFor(t.db, id);
  const { rows } = await t.pg.query<{ organization_id: string }>(
    'select organization_id from core.member where user_id=$1',
    [id],
  );
  expect(rows).toHaveLength(1);
  return buildAuthContext(t.db, { ...user, orgId: rows[0]!.organization_id });
}

const fields = [
  ['carrier_cost', 'package.shipping_cost', 23],
  ['carrier_account_data', 'carrierAccountNumber', 'Demo-456'],
  ['rate_shopping_data', 'rateShoppingResult.price', 49],
] as const;
const row = {
  code: 'SO1',
  'package.shipping_cost': 23,
  carrierAccountNumber: 'Demo-456',
  rateShoppingResult: { price: 49 },
};
const columns = ['code', ...fields.map(([, key]) => key)].map((key) => ({ key, label: key }));

describe('WMS Core independent stored workbook field restrictions', () => {
  let seed: SeededDb;
  let temp: TempStore;
  beforeAll(async () => {
    seed = await seededDb();
    temp = tempStore();
    await setupCore(seed);
  }, 120000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await seed?.close();
    temp?.cleanup();
  });

  async function selectRoles(mask: number) {
    const userId = seed.ids.viewer;
    await setFields(
      seed,
      fields.filter((_, i) => mask & (1 << i)).map(([field]) => field),
    );
    const auth = await authFor(seed, userId);
    expect([...auth.restrictions].sort()).toEqual(
      fields
        .filter((_, i) => mask & (1 << i))
        .map(([deny]) => deny)
        .sort(),
    );
    return auth;
  }

  for (let mask = 0; mask < 8; mask++) {
    const label =
      fields
        .filter((_, i) => mask & (1 << i))
        .map(([deny]) => deny)
        .join(' + ') || 'unrestricted';
    it(
      label + ' preserves exact visible cells and blocks every stricter download',
      async () => {
        const { db } = seed;
        const auth = await selectRoles(mask);
        const task = await queueExport(db, { auth, gridKey: 'orders-backlog', query: '' });
        const result = await runExport(db, task.id, {
          auth,
          store: temp.store,
          columns,
          provider: { fetchPage: () => ({ rows: [structuredClone(row)], total: 1 }) },
        });
        expect(result.status).toBe('completed');
        const fileId = result.fileId!;
        await expect(authorizeFileRead(db, temp.store, auth, fileId)).resolves.toMatchObject({ id: fileId });
        const workbook = new ExcelJS.Workbook();
        const { bytes } = await temp.store.read(db, fileId);
        await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
        expect(workbook.worksheets).toHaveLength(1);
        const sheet = workbook.worksheets[0]!;
        const allowed = fields.filter((_, i) => !(mask & (1 << i)));
        expect(sheet.rowCount).toBe(2);
        expect(sheet.columnCount).toBe(allowed.length + 1);
        const values = (n: number) =>
          Array.from({ length: sheet.columnCount }, (_, i) => sheet.getCell(n, i + 1).value);
        expect(values(1)).toEqual(['code', ...allowed.map(([, key]) => key)]);
        expect(values(2)).toEqual(['SO1', ...allowed.map(([, , value]) => value)]);
        // Exercise every strict superset of the original restrictions.
        for (let more = 0; more < 8; more++) {
          if (more === mask || (more & mask) !== mask) continue;
          const stricter = await selectRoles(more);

          expect(stricter.permissions).toEqual(auth.permissions);
          await expect(authorizeFileRead(db, temp.store, stricter, fileId)).rejects.toMatchObject({
            code: 'NOT_FOUND',
          });
        }
        // Restore the original field policy before removing just the read grant.
        const restored = await selectRoles(mask);
        await expect(authorizeFileRead(db, temp.store, restored, fileId)).resolves.toMatchObject({
          id: fileId,
        });
        await revoke(seed);
        try {
          const revoked = await authFor(seed, seed.ids.viewer);
          expect(revoked.permissions.size).toBe(0);
          await expect(authorizeFileRead(db, temp.store, revoked, fileId)).rejects.toMatchObject({
            code: 'NOT_FOUND',
          });
        } finally {
          await restore(seed);
        }
      },
      60000,
    );
  }
});
