/**
 * The bundled demo snapshot (`seed-snapshot/`) is built from a local seed, so its user rows carry the
 * hash of the local seed password. A hosted restore gives every user the hash of the operator's own
 * password instead (fix list F-144).
 */
import { hashPassword } from '@/server/auth/password';
import type { DataSnapshot } from '@/server/db/restore-snapshot';

const USERS_TABLE = 'users';
const HASH_COLUMN = 'password_hash';

/** PURE apart from the hash. The same snapshot with every user's password hash replaced. */
export function withSnapshotPassword(snapshot: DataSnapshot, password: string): DataSnapshot {
  const hash = hashPassword(password);
  return {
    tables: snapshot.tables.map((table) =>
      table.name === USERS_TABLE
        ? { name: table.name, rows: table.rows.map((row) => ({ ...row, [HASH_COLUMN]: hash })) }
        : table,
    ),
  };
}
