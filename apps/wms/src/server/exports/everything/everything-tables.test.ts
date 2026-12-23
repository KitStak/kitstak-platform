import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { is } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { encryptCredentials } from '@/server/integrations/crypto';
import { csvCell, csvLine, everythingFileName, readmeText, withoutSecrets } from './export-everything';
import {
  EXCLUDED_TABLES,
  EXPORT_TABLES,
  exportColumnsOf,
  SECRET_COLUMN,
  TABLES_OUTSIDE_SCHEMA_FILE,
} from './tables';

/** An en dash, an em dash, or two hyphens in a row: none may appear in anything a person reads. */
const DASHES = new RegExp('[\\u2013\\u2014]|-{2}');

const schemaTables = (Object.values(schema) as unknown[])
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table as PgTable).name);

describe('the table list of Export everything', () => {
  it('names every table of the schema exactly once: exported, or left out with a reason', () => {
    const exported = EXPORT_TABLES.map((t) => getTableConfig(t.table).name);
    expect(new Set(exported).size).toBe(exported.length);
    for (const name of exported) expect(EXCLUDED_TABLES[name], name).toBeUndefined();
    const known = new Set([...exported, ...Object.keys(EXCLUDED_TABLES)]);
    expect(schemaTables.filter((name) => !known.has(name))).toEqual([]);
    expect([...known].filter((name) => !schemaTables.includes(name)).sort()).toEqual(
      TABLES_OUTSIDE_SCHEMA_FILE,
    );
  });

  it('never exports credentials, sign-in data, printer tokens or logs', () => {
    const exported = new Set(EXPORT_TABLES.map((t) => getTableConfig(t.table).name));
    for (const name of [
      'channel_connections',
      'carrier_connections',
      'carrier_third_party_accounts',
      'user_printers',
      'user_sessions',
      'password_reset_tokens',
      'apps',
      'audit_log',
      'change_log',
      'carrier_call_logs',
      'channel_runs',
      'background_tasks',
    ])
      expect(exported.has(name), name).toBe(false);
  });

  it('exports no column whose name marks a secret', () => {
    for (const table of EXPORT_TABLES) {
      const { name, columns } = exportColumnsOf(table);
      for (const column of Object.keys(columns))
        expect(SECRET_COLUMN.test(column), `${name}.${column}`).toBe(false);
    }
    const users = exportColumnsOf(EXPORT_TABLES.find((t) => t.file === 'users.csv')!);
    expect(Object.keys(users.columns)).toEqual(
      expect.arrayContaining(['id', 'email', 'name', 'role', 'is_active']),
    );
    expect(users.columns.password_hash).toBeUndefined();
    const files = exportColumnsOf(EXPORT_TABLES.find((t) => t.file === 'files.csv')!);
    expect(files.columns.storage_path).toBeUndefined();
    expect(Object.keys(files.columns)).toEqual(expect.arrayContaining(['name', 'size', 'owner_entity_id']));
  });

  it('gives every table a primary key to page by, a unique file name and plain words', () => {
    const names = EXPORT_TABLES.map((t) => t.file);
    expect(new Set(names).size).toBe(names.length);
    for (const table of EXPORT_TABLES) {
      expect(exportColumnsOf(table).key.length, table.file).toBeGreaterThan(0);
      expect(table.file).toMatch(/^[a-z_]+\.csv$/);
      expect(DASHES.test(table.about), table.file).toBe(false);
    }
  });

  it('covers the records a customer carries elsewhere', () => {
    const exported = new Set(EXPORT_TABLES.map((t) => getTableConfig(t.table).name));
    for (const name of [
      'products',
      'inventory',
      'locations',
      'warehouses',
      'clients',
      'customers',
      'vendors',
      'shipment_orders',
      'order_lines',
      'shipments',
      'shipment_items',
      'shipment_packages',
      'receipts',
      'purchase_orders',
      'purchase_order_lines',
      'return_orders',
      'return_order_lines',
      'work_orders',
      'kit_components',
      'license_plates',
    ])
      expect(exported.has(name), name).toBe(true);
  });
});

describe('csvCell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });

  it('neutralises text a spreadsheet would run as a formula', () => {
    expect(csvCell('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell('@import')).toBe("'@import");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe('"\'\rx"');
    expect(csvCell('=1,2')).toBe('"\'=1,2"');
  });

  it('writes numbers, booleans, dates, JSON and empty values as they are', () => {
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(1.5)).toBe('1.5');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(csvCell({ a: 1, b: ['x'] })).toBe('"{""a"":1,""b"":[""x""]}"');
    expect(csvLine(['a', 1, null])).toBe('a,1,\r\n');
  });
});

describe('withoutSecrets', () => {
  it('drops secret keys from JSON at any depth and blanks sealed values', () => {
    const sealed = `v1.${'a'.repeat(16)}.${'b'.repeat(22)}.${'c'.repeat(40)}`;
    expect(
      withoutSecrets({
        currency: 'USD',
        mail: { host: 'smtp.example.invalid', username: 'ada', secret: sealed, apiKey: 'k' },
        list: [{ accessToken: 't', name: 'x' }, sealed],
        __sealed: sealed,
      }),
    ).toEqual({
      currency: 'USD',
      mail: { host: 'smtp.example.invalid', username: 'ada' },
      list: [{ name: 'x' }, ''],
    });
    expect(withoutSecrets(sealed)).toBe('');
    // The real thing, so this cannot drift from the vault's format.
    expect(withoutSecrets(encryptCredentials({ password: 'hunter2' }))).toBe('');
  });

  it('leaves ordinary values alone', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    expect(withoutSecrets('v1.2 release notes')).toBe('v1.2 release notes');
    expect(withoutSecrets(12)).toBe(12);
    expect(withoutSecrets(null)).toBe(null);
    expect(withoutSecrets(at)).toBe(at);
    expect(withoutSecrets({ trackingNumbers: ['1Z'], gridKey: 'orders' })).toEqual({
      trackingNumbers: ['1Z'],
      gridKey: 'orders',
    });
  });
});

describe('README.txt', () => {
  const at = new Date('2026-12-23T09:05:00Z');
  const base = { company: 'Acme', madeBy: 'ada@acme.example', at };

  it('lists every file with its rows and says the export is complete', () => {
    const text = readmeText({
      ...base,
      files: [
        { file: 'products.csv', about: 'Products', rows: 1, state: 'complete' },
        { file: 'orders.csv', about: 'Orders', rows: 12, state: 'complete' },
      ],
    });
    expect(text).toContain('Company: Acme');
    expect(text).toContain('Made: 2026-12-23 09:05 UTC');
    expect(text).toContain('products.csv · Products · 1 row\r\n');
    expect(text).toContain('orders.csv · Orders · 12 rows\r\n');
    expect(text).toContain('This export is complete');
    expect(text).not.toContain('NOT COMPLETE');
    expect(DASHES.test(text)).toBe(false);
  });

  it('never hides a limit: cut and skipped files are named', () => {
    const text = readmeText({
      ...base,
      files: [
        { file: 'products.csv', about: 'Products', rows: 3, state: 'complete' },
        { file: 'inventory_transactions.csv', about: 'Movements', rows: 4000, state: 'cut' },
        { file: 'missing_log.csv', about: 'Missing', rows: 0, state: 'skipped' },
      ],
    });
    expect(text).toContain('THIS EXPORT IS NOT COMPLETE.');
    expect(text).toContain('3.5 GB');
    expect(text).toContain('inventory_transactions.csv · Movements · CUT SHORT after 4000 rows');
    expect(text).toContain('missing_log.csv · Missing · NOT EXPORTED');
    expect(DASHES.test(text)).toBe(false);
  });

  it('names the download by date', () => {
    expect(everythingFileName(at)).toBe('kitstak-wms-export-2026-12-23.zip');
  });
});
