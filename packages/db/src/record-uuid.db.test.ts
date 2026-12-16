import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestOrg, databaseReady, pgCode } from './programs/test-support';
import { linkRecords } from './record-links';

const ready = await databaseReady(['core.record_links']);

it.skipIf(!ready)('joins on UUIDs while retaining opaque source keys for the owning app', async () => {
  const org = await createTestOrg('record-uuid');
  const from = { type: 'pm_variant', id: 'a' + randomUUID().slice(1) } as const;
  const to = { type: 'wms_product', id: 'KIT-a:1' } as const;
  try {
    const edge = await linkRecords(org.db, { orgId: org.orgId, from, to, relation: 'uses_kit' });
    const read = () =>
      org.query(
        `select from_uuid, to_uuid, to_id, pg_typeof(from_uuid)::text as source_type,
              pg_typeof(to_uuid)::text as target_type,
              to_uuid=core.record_uuid(org_id,to_type,to_id) stable,
              to_uuid<>core.record_uuid($2,to_type,to_id) separate_org,
              to_uuid<>core.record_uuid(org_id,'wms_client',to_id) separate_type
       from core.record_links where id=$1`,
        [edge.id, randomUUID()],
      );
    expect(await read()).toEqual([
      {
        from_uuid: from.id,
        to_uuid: expect.stringMatching(
          /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
        ),
        to_id: to.id,
        source_type: 'uuid',
        target_type: 'uuid',
        stable: true,
        separate_org: true,
        separate_type: true,
      },
    ]);
    const product = randomUUID();
    await org.query('update core.record_links set to_id=$2 where id=$1', [edge.id, product]);
    expect((await read())[0]).toMatchObject({ to_uuid: product, to_id: product });
    await expect(
      org.query(
        `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation)
       values($1,'pm_variant',$2,'wms_product',$3,'uses_kit')`,
        [org.orgId, from.id.toUpperCase(), randomUUID()],
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  } finally {
    await org.destroy();
  }
});

it.skipIf(!ready)('keeps a symmetric edge unique across reversed and differently cased UUIDs', async () => {
  const org = await createTestOrg('symmetric');
  try {
    const a = { type: 'core_item', id: 'a' + randomUUID().slice(1) } as const;
    const b = { type: 'core_item', id: 'b' + randomUUID().slice(1) } as const;
    const edge = await linkRecords(org.db, { orgId: org.orgId, from: a, to: b, relation: 'related' });
    const repeated = await linkRecords(org.db, {
      orgId: org.orgId,
      from: { ...b, id: b.id.toUpperCase() },
      to: a,
      relation: 'related',
    });
    expect(repeated.id).toEqual(edge.id);
    await expect(
      org.query(
        `insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation)
      values($1,'core_item',$2,'core_item',$3,'related')`,
        [org.orgId, b.id, a.id],
      ),
    ).rejects.toSatisfy((e) => pgCode(e) === '23505');
  } finally {
    await org.destroy();
  }
});
