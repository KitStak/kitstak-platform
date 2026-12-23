import { retryDelivery } from './delivery-retry';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, it } from 'vitest';
import { projectsRecovery } from '@kitstak/pm-bridge/recovery';
import { ledgerRecovery } from '@kitstak/ledger-bridge/recovery';
import { pulseRecovery } from '@kitstak/pulse-bridge/recovery';
import { createTestOrg, databaseReady } from '../../../../packages/db/src/programs/test-support';

const ready = await databaseReady([
  'core.event_recoveries',
  'pm.integration_events',
  'pulse.bridge_events',
  'ledger.bridge_events',
]);
for (const [inbox, seed] of [
  [
    projectsRecovery,
    "insert into pm.integration_events(org_id,id,source,kind,attempts,claimed_until) values($1,$2,'crm','record_status_changed',5,now()-interval '1 minute')",
  ],
  [
    ledgerRecovery,
    "insert into ledger.bridge_events(org_id,id,kind,target_id,attempts,parked_at,last_error) values($1,$2,'wms_bill_sent','test',5,now(),'private')",
  ],
  [
    pulseRecovery,
    "insert into pulse.bridge_events(org_id,id,kind,target_id,attempts,processed_at,last_error) values($1,$2,'pm_program_changed','test',5,now(),'private')",
  ],
] as const) {
  it.skipIf(!ready)(
    inbox.consumer + ' queues a specific parked generation once and records the operator',
    async () => {
      const a = await createTestOrg('recovery'),
        b = await createTestOrg('neighbor');
      const id = randomUUID();
      try {
        await a.query(seed, [a.orgId, id]);
        const rows = await inbox.list(a.db, a);
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toContain('private');
        const generation = rows[0]!.generation;
        const denied = { orgId: a.orgId, userId: await a.addUser('member') };
        await expect(inbox.list(a.db, denied)).rejects.toThrow('Directory access denied');
        await expect(inbox.retry(a.db, denied, id, generation)).rejects.toThrow('Directory access denied');
        expect(await inbox.list(b.db, b)).toEqual([]);
        expect(await inbox.retry(b.db, b, id, generation)).toBe(false);
        expect(await inbox.retry(a.db, a, id, '0')).toBe(false);
        const retry = () => inbox.retry(a.db, a, id, generation);
        expect((await Promise.all([retry(), retry()])).sort()).toEqual([false, true]);
        expect(await inbox.list(a.db, a)).toEqual([]);
        expect(
          await a.query(
            'select actor_id,consumer,attempts from core.event_recoveries where org_id=$1 and event_id=$2',
            [a.orgId, id],
          ),
        ).toEqual([{ actor_id: a.userId, consumer: inbox.consumer, attempts: 5 }]);
      } finally {
        await a.destroy();
        await b.destroy();
      }
    },
  );
  it.skipIf(!ready)(
    inbox.consumer + ' dismisses a specific parked generation once and records the operator',
    async () => {
      const a = await createTestOrg('dismissal'),
        b = await createTestOrg('neighbor');
      const id = randomUUID();
      try {
        await a.query(seed, [a.orgId, id]);
        const generation = (await inbox.list(a.db, a))[0]!.generation;
        const denied = { orgId: a.orgId, userId: await a.addUser('member') };
        await expect(inbox.dismiss(a.db, denied, id, generation)).rejects.toThrow('Directory access denied');
        expect(await inbox.dismiss(b.db, b, id, generation)).toBe(false);
        expect(await inbox.dismiss(a.db, a, id, '0')).toBe(false);
        const form = new FormData();
        form.set('org', a.orgId);
        form.set('id', id);
        form.set('parked', generation);
        form.set('inbox', 'legacy');
        form.set('consumer', inbox.consumer);
        const submit = () => retryDelivery(a.db, a, form, 'dismiss');
        expect((await Promise.all([submit(), submit()])).sort()).toEqual([false, true]);
        expect(await inbox.list(a.db, a)).toEqual([]);
        // Dismissed is done: the old form cannot queue it again.
        expect(await inbox.retry(a.db, a, id, generation)).toBe(false);
        expect(
          await a.query(
            'select actor_id,consumer,attempts,reason from core.event_recoveries where org_id=$1 and event_id=$2',
            [a.orgId, id],
          ),
        ).toEqual([
          {
            actor_id: a.userId,
            consumer: inbox.consumer,
            attempts: 5,
            reason: 'dismissed:legacy_handler_failed',
          },
        ]);
      } finally {
        await a.destroy();
        await b.destroy();
      }
    },
  );
}
it.skipIf(!ready)(
  'leaves active and completed Projects events alone and rejects stale forms after re-parking',
  async () => {
    const a = await createTestOrg('project-recovery');
    try {
      await a.query(
        "insert into pm.integration_events(org_id,source,kind,attempts,claimed_until,processed_at) values($1,'crm','record_status_changed',5,now()+interval '1 hour',null),($1,'crm','record_status_changed',5,null,now())",
        [a.orgId],
      );
      expect(await projectsRecovery.list(a.db, a)).toEqual([]);
      const park = () =>
        a.query(
          'update pm.integration_events set attempts=5,claimed_until=null where org_id=$1 and processed_at is null',
          [a.orgId],
        );
      await park();
      const [row] = await projectsRecovery.list(a.db, a);
      const retry = () => projectsRecovery.retry(a.db, a, row!.id, row!.generation);
      expect(await retry()).toBe(true);
      await park();
      expect(await retry()).toBe(false);
    } finally {
      await a.destroy();
    }
  },
);
it.skipIf(!ready)(
  'preserves a pending Pulse update on the same target and records no false retry',
  async () => {
    const a = await createTestOrg('pulse-recovery');
    try {
      await a.query(
        "insert into pulse.bridge_events(org_id,kind,target_id,attempts,last_error,processed_at) values($1,'pm_program_changed','x',5,'private',now()),($1,'pm_program_changed','x',1,null,null)",
        [a.orgId],
      );
      const [row] = await pulseRecovery.list(a.db, a);
      expect(row!.blocked).toBe(true);
      expect(await pulseRecovery.retry(a.db, a, row!.id, row!.generation)).toBe(false);
      expect(
        await a.query('select attempts from pulse.bridge_events where org_id=$1 order by attempts', [
          a.orgId,
        ]),
      ).toEqual([{ attempts: 1 }, { attempts: 5 }]);
      expect(await a.query('select id from core.event_recoveries where org_id=$1', [a.orgId])).toEqual([]);
    } finally {
      await a.destroy();
    }
  },
);

it.skipIf(!ready)(
  'routes valid Portal retries after a newer Pulse refresh without changing its receipt',
  async () => {
    const a = await createTestOrg('refresh');
    try {
      await a.query(
        "insert into pulse.bridge_events(org_id,kind,target_id,attempts,last_error,created_at,processed_at) values($1,'pm_program_changed','x',5,'private',now()-interval '1 day',now()-interval '1 day'),($1,'pm_program_changed','x',1,null,now(),now())",
        [a.orgId],
      );
      const [row] = await pulseRecovery.list(a.db, a);
      expect(row!.blocked).toBe(false);
      const form = new FormData();
      form.set('org', a.orgId);
      form.set('id', row!.id);
      form.set('parked', row!.generation);
      form.set('inbox', 'legacy');
      form.set('consumer', 'other');
      const submit = () => retryDelivery(a.db, a, form);
      expect(await submit()).toBeNull();
      form.set('consumer', 'pulse');
      form.set('org', randomUUID());
      expect(await submit()).toBeNull();
      form.set('org', a.orgId);
      expect(await submit()).toBe(true);
      expect(await submit()).toBe(false);
      expect(
        await a.query(
          'select attempts,processed_at is null pending from pulse.bridge_events where org_id=$1 order by attempts',
          [a.orgId],
        ),
      ).toEqual([
        { attempts: 0, pending: true },
        { attempts: 1, pending: false },
      ]);
    } finally {
      await a.destroy();
    }
  },
);

it.skipIf(!ready)(
  'a dismissed row is not taken by its app again, and a Pulse row a newer note replaced may be dismissed',
  async () => {
    const a = await createTestOrg('dismissed-rows');
    try {
      await a.query(
        "insert into pm.integration_events(org_id,source,kind,attempts,claimed_until) values($1,'crm','record_status_changed',5,null)",
        [a.orgId],
      );
      await a.query(
        "insert into ledger.bridge_events(org_id,kind,target_id,attempts,parked_at,last_error) values($1,'wms_bill_sent','t',5,now(),'private')",
        [a.orgId],
      );
      await a.query(
        "insert into pulse.bridge_events(org_id,kind,target_id,attempts,last_error,processed_at) values($1,'pm_program_changed','x',5,'private',now()),($1,'pm_program_changed','x',1,null,null)",
        [a.orgId],
      );
      for (const inbox of [projectsRecovery, ledgerRecovery, pulseRecovery]) {
        const [row] = await inbox.list(a.db, a);
        expect(await inbox.dismiss(a.db, a, row!.id, row!.generation)).toBe(true);
      }
      expect(
        await a.query('select processed_at is not null done from pm.integration_events where org_id=$1', [
          a.orgId,
        ]),
      ).toEqual([{ done: true }]);
      expect(
        await a.query(
          'select processed_at is not null done,parked_at is not null parked,last_error from ledger.bridge_events where org_id=$1',
          [a.orgId],
        ),
      ).toEqual([{ done: true, parked: false, last_error: null }]);
      // The pending Pulse note is untouched; the parked one keeps its attempts and loses its error.
      expect(
        await a.query(
          'select attempts,processed_at is null pending,last_error from pulse.bridge_events where org_id=$1 order by attempts',
          [a.orgId],
        ),
      ).toEqual([
        { attempts: 1, pending: true, last_error: null },
        { attempts: 5, pending: false, last_error: null },
      ]);
      expect(
        await a.query('select consumer from core.event_recoveries where org_id=$1 order by consumer', [
          a.orgId,
        ]),
      ).toEqual([{ consumer: 'ledger' }, { consumer: 'projects' }, { consumer: 'pulse' }]);
    } finally {
      await a.destroy();
    }
  },
);

// F-155: the hosted guards give Portal's login single columns, so a column the recovery writes and
// the guard file leaves out fails only there. The nightly service isolation rehearsal runs the whole
// file as Portal's own login. This runs both actions with exactly the inbox UPDATE grants the file gives
// Portal: its own for Projects, and for Ledger and Pulse those of kitstak_scoped, which every app login
// is a member of.
it.skipIf(!ready)(
  'retries and dismisses with only the inbox columns the guard file grants Portal',
  async () => {
    const guards = readFileSync(
      new URL('../../../../deploy/tenant-guards/runtime.sql', import.meta.url),
      'utf8',
    );
    const a = await createTestOrg('grants');
    const role = 'probe_' + randomUUID().replaceAll('-', '');
    try {
      for (const [inbox, seed, table] of [
        [
          projectsRecovery,
          "insert into pm.integration_events(org_id,id,source,kind,attempts,claimed_until) values($1,$2,'crm','record_status_changed',5,now()-interval '1 minute')",
          'pm.integration_events',
        ],
        [
          ledgerRecovery,
          "insert into ledger.bridge_events(org_id,id,kind,target_id,attempts,parked_at,last_error) values($1,$2::uuid,'wms_bill_sent',$2::text,5,now(),'private')",
          'ledger.bridge_events',
        ],
        [
          pulseRecovery,
          "insert into pulse.bridge_events(org_id,id,kind,target_id,attempts,processed_at,last_error) values($1,$2::uuid,'pm_program_changed',$2::text,5,now(),'private')",
          'pulse.bridge_events',
        ],
      ] as const) {
        const grants = [
          ...guards.matchAll(
            /^GRANT (?:[A-Z]+, ?)*UPDATE(\([a-z_,]+\))? ON ([a-z_., ]+) TO kitstak_(?:portal|scoped);$/gm,
          ),
        ].filter((grant) => grant[2]!.split(/, */).includes(table));
        expect(grants, table).not.toEqual([]);
        const [retried, dismissed] = [randomUUID(), randomUUID()];
        for (const id of [retried, dismissed]) await a.query(seed, [a.orgId, id]);
        const rows = await inbox.list(a.db, a);
        const generation = (id: string) => rows.find((row) => row.id === id)!.generation;
        await a.tx(async (c) => {
          const handle = drizzle(c);
          const db: Parameters<typeof inbox.list>[0] = {
            execute: (query) => handle.execute(query),
            transaction: (fn) => fn(db),
          };
          // Everything around the inbox is open to the probe. Only the inbox columns are in question.
          await c.query(`create role ${role} bypassrls`);
          await c.query(`grant pg_read_all_data to ${role}`);
          await c.query(`grant update(role) on core.member to ${role}`);
          await c.query(`grant insert on core.event_recoveries to ${role}`);
          for (const grant of grants) await c.query(`grant update${grant[1] ?? ''} on ${table} to ${role}`);
          await c.query(`set local role ${role}`);
          expect(await inbox.retry(db, a, retried, generation(retried)), table).toBe(true);
          expect(await inbox.dismiss(db, a, dismissed, generation(dismissed)), table).toBe(true);
          await c.query('reset role');
          await c.query(`drop owned by ${role}`);
          await c.query(`drop role ${role}`);
        });
        expect(await inbox.list(a.db, a)).toEqual([]);
      }
    } finally {
      await a.destroy();
    }
  },
);

// The 30 day limit (D9). Each inbox dates a parked row its own way.
for (const [inbox, seed, age] of [
  [
    projectsRecovery,
    "insert into pm.integration_events(org_id,id,source,kind,attempts,claimed_until) values($1,$2,'crm','record_status_changed',5,now()-interval '1 minute')",
    'update pm.integration_events set created_at=now()-$3::interval where org_id=$1 and id=$2',
  ],
  [
    ledgerRecovery,
    "insert into ledger.bridge_events(org_id,id,kind,target_id,attempts,parked_at,last_error) values($1,$2::uuid,'wms_bill_sent',$2::text,5,now(),'private')",
    'update ledger.bridge_events set parked_at=now()-$3::interval where org_id=$1 and id=$2',
  ],
  [
    pulseRecovery,
    "insert into pulse.bridge_events(org_id,id,kind,target_id,attempts,processed_at,last_error) values($1,$2::uuid,'pm_program_changed',$2::text,5,now(),'private')",
    'update pulse.bridge_events set updated_at=now()-$3::interval where org_id=$1 and id=$2',
  ],
] as const) {
  it.skipIf(!ready)(
    inbox.consumer +
      ' closes a row parked past 30 days once, for its workspace only, with no person on record',
    async () => {
      const a = await createTestOrg('limit'),
        b = await createTestOrg('neighbor');
      const old = randomUUID(),
        recent = randomUUID(),
        theirs = randomUUID();
      try {
        for (const [org, id, days] of [
          [a, old, '31 days'],
          [a, recent, '29 days'],
          [b, theirs, '31 days'],
        ] as const) {
          await org.query(seed, [org.orgId, id]);
          await org.query(age, [org.orgId, id, days]);
        }
        expect(await a.tx((c) => inbox.expire(c, a.orgId))).toBe(1);
        expect(await a.tx((c) => inbox.expire(c, a.orgId))).toBe(0);
        expect((await inbox.list(a.db, a)).map((r) => r.id)).toEqual([recent]);
        expect((await inbox.list(b.db, b)).map((r) => r.id)).toEqual([theirs]);
        expect(
          await a.query(
            'select org_id,event_id,actor_id,consumer,attempts,reason from core.event_recoveries where org_id in ($1,$2)',
            [a.orgId, b.orgId],
          ),
        ).toEqual([
          {
            org_id: a.orgId,
            event_id: old,
            actor_id: null,
            consumer: inbox.consumer,
            attempts: 5,
            reason: 'expired:legacy_handler_failed',
          },
        ]);
      } finally {
        await a.destroy();
        await b.destroy();
      }
    },
  );
}
