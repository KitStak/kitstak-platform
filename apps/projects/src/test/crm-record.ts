import { randomUUID } from 'node:crypto';
import type { TestOrg } from './db';

/** Minimal live board and record for project writes that point into CRM. */
export async function crmRecord(org: TestOrg, kind: 'deals' | 'accounts' = 'deals') {
  const workspace = randomUUID(),
    board = randomUUID(),
    group = randomUUID(),
    item = randomUUID();
  await org.query("insert into crm.workspaces(id,org_id,name,position) values($1,$2,'Sales','a0')", [
    workspace,
    org.orgId,
  ]);
  await org.query(
    "insert into crm.boards(id,org_id,workspace_id,name,kind,position) values($1,$2,$3,'Sales',$4,'a0')",
    [board, org.orgId, workspace, kind],
  );
  await org.query("insert into crm.groups(id,org_id,board_id,title,position) values($1,$2,$3,'Open','a0')", [
    group,
    org.orgId,
    board,
  ]);
  await org.query(
    "insert into crm.items(id,org_id,board_id,group_id,name,position) values($1,$2,$3,$4,'Example','a0')",
    [item, org.orgId, board, group],
  );
  return item;
}
