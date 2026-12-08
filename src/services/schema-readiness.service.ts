import { loadMigrations, pendingMigrations, DEFAULT_MIGRATIONS_DIR, type MigrationFile, type MigrationRecord } from "../db/migrations.js";
import type { RowDataPacket } from "mysql2";
import pool from "../config/database.js";
export function schemaIsCurrent(files: MigrationFile[], records: MigrationRecord[]): boolean {
  try { return files.length > 0 && pendingMigrations(files, records).length === 0; }
  catch { return false; }
}
// Files are immutable within an image. Retry loading if an initial read fails.
let files: Promise<MigrationFile[]> | undefined;
export async function assertSchemaReady(): Promise<void> {
  files ??= loadMigrations(DEFAULT_MIGRATIONS_DIR).catch(e => { files = undefined; throw e; });
  const expected = await files;
  const [rows] = await pool.query<(RowDataPacket & MigrationRecord)[]>({sql:"SELECT migration_id, checksum, state FROM schema_migrations ORDER BY migration_id", timeout:2000});
  if (!schemaIsCurrent(expected, rows)) throw new Error("SCHEMA_NOT_READY");
}
