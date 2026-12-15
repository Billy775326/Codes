import type { DatabaseSync } from 'node:sqlite';

/** Only synchronous SQLite writes may share this transaction. */
export function transaction<T extends boolean | void>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
