/** T-03 (DB-07, DATA-01). A shared Core master that another record points at is archived, never deleted. */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

const ready = await databaseReady([
  'core.items',
  'core.catalog_bindings',
  'crm.core_item_links',
  'pulse.clients',
  'ledger.bills',
  'crew.people',
]);

/** The tables whose rows other apps point at. */
const MASTERS = [
  'core.addresses',
  'core.catalog_entries',
  'core.contacts',
  'core.customers',
  'core.facilities',
  'core.items',
  'core.people',
  'core.vendors',
];

/** Foreign keys that change or remove the pointing row, and the trigger that refuses the delete first. */
const GUARDED = {
  'core.catalog_bindings -> core.catalog_entries': 'keep_referenced_catalog_entry',
  'crm.core_item_links -> core.items': 'keep_referenced_item',
  'crm.customer_links -> core.customers': 'keep_referenced_customer',
  'pm.projects -> core.customers': 'keep_referenced_customer',
  'pulse.clients -> core.customers': 'keep_referenced_customer',
};

/** Parts of the master itself. They have no meaning without it and no other app owns them. */
const OWN_PARTS = [
  'core.catalog_history -> core.catalog_entries',
  'core.contact_channels -> core.contacts',
  'core.contact_owners -> core.contacts',
];

describe.skipIf(!ready)('master delete guard', () => {
  it('every foreign key into a Core master refuses the delete, has a guard, or is a part of the master', async () => {
    const org = await createTestOrg('master-fk');
    try {
      // confdeltype: a and r refuse. c, n and d delete or blank the pointing row.
      const keys = await org.query<{ link: string; action: string }>(
        `select conrelid::regclass::text || ' -> ' || confrelid::regclass::text as link, confdeltype as action
           from pg_constraint
          where contype = 'f' and confrelid = any ($1::text[]::regclass[])`,
        [MASTERS],
      );
      expect(keys.length).toBeGreaterThan(20);
      const following = [...new Set(keys.filter((key) => !'ar'.includes(key.action)).map((key) => key.link))];
      expect(following.sort()).toEqual([...Object.keys(GUARDED), ...OWN_PARTS].sort());

      for (const [link, trigger] of Object.entries(GUARDED)) {
        const master = link.split(' -> ')[1];
        // tgtype 11 is a BEFORE DELETE trigger for each row. O is enabled.
        expect(
          await org.query(
            'select tgtype::int as type, tgenabled as enabled from pg_trigger where tgrelid = $1::regclass and tgname = $2',
            [master, trigger],
          ),
          link,
        ).toEqual([{ type: 11, enabled: 'O' }]);
      }
    } finally {
      await org.destroy();
    }
  });

  it('refuses to delete an item a CRM record uses, and keeps the link', async () => {
    const org = await createTestOrg('item-guard');
    try {
      const { used, free, crmItem } = await seedItems(org);
      const refused = { code: '23503', constraint: 'item_still_referenced' };
      await expect(org.query('delete from core.items where id=$1', [used])).rejects.toMatchObject(refused);
      await expect(org.query('delete from core.items where org_id=$1', [org.orgId])).rejects.toMatchObject(
        refused,
      );
      expect(
        await org.query('select core_item_id, item_id from crm.core_item_links where org_id=$1', [org.orgId]),
      ).toEqual([{ core_item_id: used, item_id: crmItem }]);

      // Archiving is the supported path, and an archived item is still protected.
      await org.query('update core.items set deleted_at=now() where id=$1', [used]);
      await expect(org.query('delete from core.items where id=$1', [used])).rejects.toMatchObject(refused);

      // An item nothing points at can be removed, and so can this one once its link is gone.
      expect(await org.query('delete from core.items where id=$1 returning id', [free])).toHaveLength(1);
      await org.query('delete from crm.core_item_links where core_item_id=$1', [used]);
      expect(await org.query('delete from core.items where id=$1 returning id', [used])).toHaveLength(1);
    } finally {
      await org.destroy();
    }
  });

  it('refuses to delete a service, department or document code that a record uses', async () => {
    const org = await createTestOrg('code-guard');
    try {
      const refused = { code: '23503', constraint: 'catalog_entry_still_referenced' };
      for (const kind of ['service', 'department', 'document']) {
        await seedCode(org, kind);
        await expect(
          org.query("delete from core.catalog_entries where org_id=$1 and kind=$2 and code='USED'", [
            org.orgId,
            kind,
          ]),
        ).rejects.toMatchObject(refused);
        expect(
          await org.query(
            "delete from core.catalog_entries where org_id=$1 and kind=$2 and code='FREE' returning code",
            [org.orgId, kind],
          ),
        ).toEqual([{ code: 'FREE' }]);
      }
      expect(
        await org.query('select kind, code from core.catalog_bindings where org_id=$1 order by kind', [
          org.orgId,
        ]),
      ).toEqual(['department', 'document', 'service'].map((kind) => ({ kind, code: 'USED' })));
    } finally {
      await org.destroy();
    }
  });

  it('still lets a whole organization be removed with its items and codes', async () => {
    const org = await createTestOrg('master-org');
    try {
      await seedItems(org);
      await seedCode(org, 'service');
      await org.query('delete from core.organization where id=$1', [org.orgId]);
      for (const table of [
        'core.items',
        'core.catalog_entries',
        'core.catalog_bindings',
        'crm.core_item_links',
      ])
        expect(await org.query(`select org_id from ${table} where org_id=$1`, [org.orgId]), table).toEqual(
          [],
        );
    } finally {
      await org.destroy();
    }
  });
});

type Org = Awaited<ReturnType<typeof createTestOrg>>;

async function seedItems(org: Org): Promise<{ used: string; free: string; crmItem: string }> {
  const id = async (text: string, values: unknown[]) =>
    (await org.query<{ id: string }>(`${text} returning id`, values))[0]!.id;
  const used = await id('insert into core.items(org_id,sku,name) values ($1,$2,$2)', [org.orgId, 'USED']);
  const free = await id('insert into core.items(org_id,sku,name) values ($1,$2,$2)', [org.orgId, 'FREE']);
  const workspace = await id("insert into crm.workspaces(org_id,name,position) values ($1,'Guard','a0')", [
    org.orgId,
  ]);
  const board = await id(
    "insert into crm.boards(org_id,workspace_id,name,position) values ($1,$2,'Guard','a0')",
    [org.orgId, workspace],
  );
  const group = await id(
    "insert into crm.groups(org_id,board_id,title,position) values ($1,$2,'Guard','a0')",
    [org.orgId, board],
  );
  const crmItem = await id(
    "insert into crm.items(org_id,board_id,group_id,name,position) values ($1,$2,$3,'Guard','a0')",
    [org.orgId, board, group],
  );
  await org.query('insert into crm.core_item_links(org_id,core_item_id,item_id) values ($1,$2,$3)', [
    org.orgId,
    used,
    crmItem,
  ]);
  return { used, free, crmItem };
}

async function seedCode(org: Org, kind: string): Promise<void> {
  await org.query(
    "insert into core.catalog_entries(org_id,kind,code,name) values ($1,$2,'USED','Used'),($1,$2,'FREE','Free')",
    [org.orgId, kind],
  );
  await org.query(
    "insert into core.catalog_bindings(org_id,kind,native_id,code,actor_id) values ($1,$2,$3,'USED',$4)",
    [org.orgId, kind, randomUUID(), org.userId],
  );
}
