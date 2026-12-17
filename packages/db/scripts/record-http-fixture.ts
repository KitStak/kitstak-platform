// The CI runner uses the same generated UUID in both disposable copies. Confirm it is
// absent from all relevant primary records rather than assuming a lookup will fail.
import { ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { isUuid } from '../src/programs/executor';

const missingRecordId = 'de000000-0000-4000-8000-000000000099';

export async function recordFixtures(
  c: PoolClient,
  app: string,
  org: string,
  guest: string,
  ids: Record<string, string>,
) {
  if (!['crm', 'projects', 'pulse', 'wms'].includes(app)) return;
  const schema = app === 'projects' ? 'pm' : app;
  const { rows: tables } = await c.query<{ relation: string }>(
    `
 select format('%I.%I',t.table_schema,t.table_name) relation
 from information_schema.tables t join information_schema.columns col
 using(table_schema,table_name)
 where t.table_type='BASE TABLE' and col.column_name='id'
 and t.table_schema in ('core',$1)
 and col.data_type in ('uuid','text','character varying')`,
    [schema],
  );
  ok(
    tables.some((t) => t.relation.startsWith(schema + '.')),
    'Missing seeded schema',
  );
  for (const { relation } of tables) {
    const result = await c.query('select 1 from ' + relation + ' where id=$1 limit 1', [missingRecordId]);
    ok(result.rowCount === 0, 'Unexpected record in synthetic fixture');
  }
  if (app === 'wms') {
    const alt = await c.query(
      `select 1 where exists(select from wms.change_log where entity_id::text=$1)
      or exists(select from wms.count_plans where code=$1)
      or exists(select from wms.shipment_orders where lower(code)=lower($1))
      or exists(select from wms.purchase_orders where lower(code)=lower($1))
      or exists(select from wms.shipment_plans where lower(code)=lower($1))
      or exists(select from wms.work_orders where code=$1)`,
      [missingRecordId],
    );
    ok(alt.rowCount === 0, 'Unexpected warehouse alias');
  }
  ids.missingRecordId = missingRecordId;
  if (app === 'crm') {
    const deals = await c.query(
      `select b.privacy, w.kind, exists(select from crm.board_members m
       where m.board_id=b.id and m.user_id=$2) as shared
       from crm.boards b join crm.workspaces w on w.id=b.workspace_id and w.org_id=b.org_id
       where b.org_id=$1 and b.kind='deals' and b.deleted_at is null and b.archived_at is null`,
      [org, guest],
    );
    ok(
      deals.rowCount === 1 &&
        deals.rows[0].privacy === 'main' &&
        deals.rows[0].kind === 'open' &&
        !deals.rows[0].shared,
      'Unexpected default deals board',
    );
    const batch = await c.query(
      "select 1 from crm.audit_log where org_id=$1 and metadata->>'batchId'=$2 limit 1",
      [org, missingRecordId],
    );
    ok(batch.rowCount === 0, 'Unexpected CRM import batch');
    const { rows } = await c.query(
      `select b.workspace_id,i.id from crm.boards b join crm.items i on i.board_id=b.id and i.org_id=b.org_id
    where b.org_id=$1 and b.id=$2 and i.parent_item_id is null and i.archived_at is null and i.deleted_at is null
    order by i.id limit 1`,
      [org, ids.boardId],
    );
    ok(isUuid(rows[0]?.workspace_id) && isUuid(rows[0]?.id), 'Missing active board item');
    ids.workspaceId = rows[0].workspace_id;
    ids.itemId = rows[0].id;
  }
  if (app === 'projects') {
    const { rows } = await c.query(
      `select id, (select key from pm.projects where id=$2 and org_id=$1) as project_key from pm.tasks
    where org_id=$1 and project_id=$2 and kind='task' and parent_task_id is null and deleted_at is null
    and not exists(select from pm.projects where crm_item_id::text=$3 or lower(key)=lower($3))
    and not exists(select from crm.items where id=$3::uuid)
    and not exists(select from pm.integration_links where target_id::text=$3)
    order by id limit 1`,
      [org, ids.projectId, missingRecordId],
    );
    ok(isUuid(rows[0]?.id), 'Missing active project task or unexpected linked record');
    ok(
      typeof rows[0].project_key === 'string' && /^[A-Z][A-Z0-9]{1,5}$/.test(rows[0].project_key),
      'Missing project key',
    );
    const program = await c.query(
      `select p.key from pm.projects p
       where p.org_id=$1 and p.key='DUDE' and p.kind='program' and p.visibility='org'
       and p.deleted_at is null and p.archived_at is null
       and p.owner_id is distinct from $2
       and not exists(select from pm.project_members m where m.project_id=p.id and m.user_id=$2)`,
      [org, guest],
    );
    ok(program.rowCount === 1, 'Missing Northwind production dashboard fixture');
    ids.programKey = program.rows[0].key;
    ids.projectKey = rows[0].project_key;
    ids.taskId = rows[0].id;
  }
}
