// The CI runner uses the same generated UUID in both disposable copies. Confirm it is
// absent from all relevant primary records rather than assuming a lookup will fail.
import { ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { isUuid } from '../src/programs/executor';

const missingRecordId = 'de000000-0000-4000-8000-000000000099';

export async function recordFixtures(c: PoolClient, app: string, org: string, ids: Record<string, string>) {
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
      or exists(select from wms.shipment_plans where lower(code)=lower($1))
      or exists(select from wms.work_orders where code=$1)`,
      [missingRecordId],
    );
    ok(alt.rowCount === 0, 'Unexpected warehouse alias');
  }
  ids.missingRecordId = missingRecordId;
  if (app === 'crm') {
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
    and not exists(select from pm.projects where crm_item_id::text=$3)
    and not exists(select from pm.integration_links where target_id::text=$3)
    order by id limit 1`,
      [org, ids.projectId, missingRecordId],
    );
    ok(isUuid(rows[0]?.id), 'Missing active project task or unexpected linked record');
    ok(
      typeof rows[0].project_key === 'string' && /^[A-Z][A-Z0-9]{1,5}$/.test(rows[0].project_key),
      'Missing project key',
    );
    ids.projectKey = rows[0].project_key;
    ids.taskId = rows[0].id;
  }
}
