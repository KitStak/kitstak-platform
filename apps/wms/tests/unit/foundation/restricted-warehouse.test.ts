import { describe, it, expect } from 'vitest';
import { tenantPostgresClient } from '@/server/db/tenant';

describe('restricted warehouse connection', () => {
  it.each(['wms', 'wms_' + 'a'.repeat(32)])(
    'stamps the registered scope for %s on every leased transaction',
    async (schema) => {
      const sent: string[] = [];
      const conn = {
        unsafe(query: string) {
          return {
            execute() {
              sent.push(query);
              return Promise.resolve([]);
            },
          };
        },
        release() {
          sent.push('release');
        },
      };
      const client = tenantPostgresClient(
        {
          reserve: async () => conn,
          begin: async (run: (tx: unknown) => Promise<void>) => run(conn),
        } as never,
        schema,
        'warehouse',
      );
      await client.unsafe('select * from wms.products');
      await client.begin(async (tx) => {
        await tx.unsafe('select * from wms.clients').execute();
      });
      const stamp = `SELECT core.scope_warehouse('${schema}'), set_config('search_path','${schema}, public',true)`;
      expect(sent).toEqual([
        'BEGIN',
        stamp,
        `select * from ${schema}.products`,
        'COMMIT',
        'release',
        stamp,
        `select * from ${schema}.clients`,
      ]);
    },
  );
  it('uses the identity role for pre-membership operations', async () => {
    const sent: string[] = [];
    const client = tenantPostgresClient(
      {
        reserve: async () => ({
          unsafe: (q: string) => ({
            execute() {
              sent.push(q);
              return Promise.resolve([]);
            },
          }),
          release() {},
        }),
      } as never,
      'wms',
      'identity',
    );
    await client.unsafe('select * from core.member');
    expect(sent).toEqual(['BEGIN', 'SET LOCAL ROLE kitstak_auth', 'select * from core.member', 'COMMIT']);
  });
});
