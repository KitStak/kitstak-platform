/**
 * F-125: `ledgerHold` (does Ledger hold this bill, asked by Export to accounting) runs every read in
 * one savepoint, so a read that fails inside the caller's transaction rolls back only the savepoint:
 * the answer is `unknown` (the export refuses that bill) and the caller's transaction goes on.
 * Without it a failed read, even one the bridge catches (`ledgerAvailability`), leaves the WMS
 * transaction aborted. The failed reads stood in for: the bridge's "is Ledger installed" read, and
 * the read of Ledger's plan for a bill on a sent Ledger invoice.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import type { BridgeExecutor } from '@kitstak/ledger-bridge';
import type { AppDb } from '@/server/api/db';
import { warehouseOrgId } from '@/server/auth/credentials';
import { ledgerHold } from '@/server/ledger/bill-changes';
import { createWorld, type World } from '../foundation/domain/fixtures';

const fail = vi.hoisted(() => ({ availability: false }));

vi.mock('@kitstak/ledger-bridge', async (importOriginal) => {
  const real = await importOriginal<typeof import('@kitstak/ledger-bridge')>();
  return {
    ...real,
    // A read that fails in the database and is caught, as the real one catches its own errors.
    ledgerAvailability: async (db: BridgeExecutor) => {
      if (!fail.availability) return real.ledgerAvailability(db);
      try {
        await db.execute(sql`select 1 / 0`);
      } catch {
        // the bridge answers "error" and never throws
      }
      return { available: false, reason: 'error' };
    },
  };
});

describe('ledgerHold never aborts the WMS transaction (F-125)', () => {
  let w: World;

  /** Runs `ask` inside a WMS transaction, then writes on it: an aborted transaction would throw here. */
  const inTransaction = async <T>(ask: (tx: AppDb) => Promise<T>): Promise<T> =>
    await w.db.transaction(async (tx) => {
      const answer = await ask(tx);
      await tx.execute(sql`create temporary table still_usable (id int) on commit drop`);
      return answer;
    });

  beforeEach(async () => {
    fail.availability = false;
    w = await createWorld();
    await w.t.pg.exec(`
      drop schema if exists ledger cascade;
      create schema ledger;
      create table ledger.invoices (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null,
        source text,
        source_ref text,
        number text,
        status text not null,
        deleted_at timestamptz,
        created_at timestamptz not null default now()
      );
      create table ledger.member_roles (id uuid primary key);
    `);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    clearEntitlementsCache();
    await w.t.pg.exec('drop schema if exists ledger cascade');
    await w.close();
  });

  it('a failed "is Ledger installed" read answers unknown and leaves the transaction usable', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fail.availability = true;
    expect(await inTransaction((tx) => ledgerHold(tx, randomUUID()))).toEqual({ kind: 'unknown' });
  });

  it('a failed read of Ledger plan for a sent invoice answers unknown and leaves the transaction usable', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    clearEntitlementsCache();
    const billId = randomUUID();
    await w.t.pg.query(
      `insert into ledger.invoices (org_id, source, source_ref, status, number) values ($1, 'wms', $2, 'sent', 'INV-9')`,
      [await warehouseOrgId(w.db), `wms:bill:${billId}`],
    );
    await w.t.pg.exec('alter table core.entitlements rename to entitlements_away');
    try {
      expect(await inTransaction((tx) => ledgerHold(tx, billId))).toEqual({ kind: 'unknown' });
    } finally {
      await w.t.pg.exec('alter table core.entitlements_away rename to entitlements');
    }
  });
});
