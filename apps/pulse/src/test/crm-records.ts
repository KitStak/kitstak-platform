/** CRM boards and records for the database tests that link to them. Setup only. */
import { randomUUID } from 'node:crypto';
import type { TestOrg } from './db';

export interface CrmBoard {
  readonly id: string;
  /** Adds a deal or an account to the board and returns its id. */
  readonly item: (name: string, values?: Record<string, unknown>, id?: string) => Promise<string>;
}

/** Makes a CRM board. A `private` board is shown to its members and to people who read every board. */
export async function createCrmBoard(
  org: Pick<TestOrg, 'orgId' | 'query'>,
  kind: 'deals' | 'accounts',
  privacy: 'main' | 'private' = 'private',
): Promise<CrmBoard> {
  const workspace = randomUUID();
  const board = randomUUID();
  const group = randomUUID();
  await org.query("insert into crm.workspaces (id, org_id, name, position) values ($1, $2, 'Sales', 'a0')", [
    workspace,
    org.orgId,
  ]);
  await org.query(
    "insert into crm.boards (id, org_id, workspace_id, name, kind, position, privacy) values ($1, $2, $3, $4, $5, 'a0', $6)",
    [board, org.orgId, workspace, `Test ${kind}`, kind, privacy],
  );
  await org.query(
    "insert into crm.groups (id, org_id, board_id, title, position) values ($1, $2, $3, 'Open', 'a0')",
    [group, org.orgId, board],
  );
  if (kind === 'deals')
    await org.query(
      "insert into crm.columns (org_id, board_id, key, title, type, position, settings) values ($1, $2, 'stage', 'Stage', 'status', 'a0', $3::jsonb)",
      [org.orgId, board, JSON.stringify({ labels: [{ id: 'won', name: 'Won', isDone: true }] })],
    );
  return {
    id: board,
    item: async (name, values = {}, id = randomUUID()) => {
      await org.query(
        `insert into crm.items (id, org_id, board_id, group_id, name, position, "values") values ($1, $2, $3, $4, $5, 'a0', $6::jsonb)`,
        [id, org.orgId, board, group, name, JSON.stringify(values)],
      );
      return id;
    },
  };
}
