/**
 * Deal won wake events (fix list F-44, KS-26): a CRM deal stage change queues one event for
 * Projects only when the org has an enabled deal won recipe, and reports a failed publication.
 */
import { describe, expect, it } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { queueDealWonCheck } from './events';
import type { BridgeExecutor } from './executor';

const dialect = new PgDialect();
const ORG = '00000000-0000-4000-8000-000000000001';
const DEAL = '00000000-0000-4000-8000-000000000002';
const USER = '00000000-0000-4000-8000-000000000003';

function fakeDb(options: { events?: boolean; recipe?: boolean; fail?: boolean } = {}) {
  const inserts: { sql: string; params: unknown[] }[] = [];
  const db: BridgeExecutor = {
    async execute(query: SQL) {
      const { sql: text, params } = dialect.sqlToQuery(query);
      if (text.includes('as installed'))
        return {
          rows: [
            {
              installed: options.events ?? true,
              events: options.events ?? true,
              kinds: true,
              programs: true,
            },
          ],
        };
      if (text.includes("to_regclass('pm.record_triggers')")) return { rows: [{ ok: true }] };
      if (text.includes('from pm.record_triggers'))
        return { rows: options.recipe === false ? [] : [{ id: 'r1' }] };
      if (text.includes('insert into core.event_outbox')) {
        if (options.fail) throw new Error('boom');
        inserts.push({ sql: text, params });
        return { rows: [{}] };
      }
      return { rows: [] };
    },
    transaction: (fn) => fn(db),
  };
  return { db, inserts };
}

describe('queueDealWonCheck', () => {
  it('queues one wake event for the deal when the org has a deal won recipe', async () => {
    const { db, inserts } = fakeDb();
    expect(await queueDealWonCheck(db, { orgId: ORG, dealId: DEAL, title: 'Acme', actorId: USER })).toBe(
      true,
    );
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.params).toEqual(
      expect.arrayContaining([
        ORG,
        DEAL,
        'deal.won_wake.v1',
        expect.stringContaining('"title":"Acme"'),
        expect.stringContaining(USER),
      ]),
    );
  });

  it('queues nothing without an enabled recipe or Projects', async () => {
    const none = fakeDb({ recipe: false });
    expect(await queueDealWonCheck(none.db, { orgId: ORG, dealId: DEAL })).toBe(false);
    expect(none.inserts).toHaveLength(0);
    const old = fakeDb({ events: false });
    expect(await queueDealWonCheck(old.db, { orgId: ORG, dealId: DEAL })).toBe(false);
    expect(old.inserts).toHaveLength(0);
  });

  it('does not cache a failed installation check or acknowledge a failed publish', async () => {
    const { db } = fakeDb();
    const original = db.execute;
    db.execute = async () => {
      throw new Error('availability failed');
    };
    const { pmAvailability } = await import('./executor');
    expect((await pmAvailability(db)).installed).toBe(false);
    await expect(queueDealWonCheck(db, { orgId: ORG, dealId: DEAL })).rejects.toThrow('availability failed');
    db.execute = original;
    expect(await queueDealWonCheck(db, { orgId: ORG, dealId: DEAL })).toBe(true);
  });
  it('ignores invalid IDs and propagates failed publication', async () => {
    expect(await queueDealWonCheck(fakeDb().db, { orgId: 'nope', dealId: DEAL })).toBe(false);
    await expect(queueDealWonCheck(fakeDb({ fail: true }).db, { orgId: ORG, dealId: DEAL })).rejects.toThrow(
      'boom',
    );
  });
});
