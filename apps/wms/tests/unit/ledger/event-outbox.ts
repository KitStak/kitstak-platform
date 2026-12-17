import { readFileSync } from 'node:fs';
import type { World } from '../foundation/domain/fixtures';

type Pg = World['t']['pg'];

// The pooled WMS PGlite database predates the shared event migrations.
const migrations = ['0030_event_outbox', '0032_delivery_operations'].map((name) =>
  readFileSync(new URL('../../../../../packages/db/drizzle/' + name + '.sql', import.meta.url), 'utf8'),
);

export async function setupEventOutbox(pg: Pg): Promise<void> {
  // readBillingStamp runs inside the bill transaction. A missing table aborts that transaction.
  await pg.exec('create table core.billing_stamps (org_id uuid primary key, version bigint not null)');
  for (const migration of migrations) await pg.exec(migration);
}

export async function dropEventOutbox(pg: Pg): Promise<void> {
  await pg.exec(
    'drop table if exists core.billing_stamps, core.event_recoveries, core.event_deliveries, core.event_outbox',
  );
}
