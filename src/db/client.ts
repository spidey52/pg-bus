/**
 * One small pool + Drizzle handle per process, and the migrator. The database is pg-bus's own
 * (DATABASE_URL); Drizzle's defaults: tables in `public`, the migration log in drizzle.__drizzle_migrations.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { join } from "node:path";
import { Pool } from "pg";
import { config } from "../config";
import * as schema from "./schema";

if (!config.databaseUrl) {
  console.error("DATABASE_URL is not set: pg-bus's own database (see .env.example)");
  process.exit(1);
}

export const MIGRATIONS = join(import.meta.dir, "migrations");
export const pool = new Pool({ connectionString: config.databaseUrl, max: config.dbPoolMax, application_name: "pg-bus" });
pool.on("error", (err) => console.error("[db] idle client error:", err.message));
export const db = drizzle(pool, { schema });

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** where this process is connected, without the password */
export function target(): string {
  const u = new URL(config.databaseUrl);
  return `${u.hostname}:${u.port || 5432}${u.pathname}`;
}

/** the api and the workers refuse to start on a database `bun run db:migrate` has not brought up to date */
export async function assertMigrated(): Promise<void> {
  const journal = JSON.parse(await Bun.file(join(MIGRATIONS, "meta", "_journal.json")).text()) as { entries: unknown[] };
  let applied = 0;
  try {
    applied = (await pool.query(`select count(*)::int as n from drizzle.__drizzle_migrations`)).rows[0].n;
  } catch {
    applied = 0;
  }
  if (applied < journal.entries.length) {
    throw new Error(`database ${target()} is not up to date (${applied}/${journal.entries.length} migrations): run \`bun run db:migrate\` first`);
  }
}

/** brings the database up to date under an advisory lock (two deploys at once never migrate together) */
export async function migrateDb(): Promise<void> {
  const lock = await pool.connect();
  try {
    await lock.query(`select pg_advisory_lock(hashtext('pg-bus:migrate'))`);
    await migrate(drizzle(lock, { schema }), { migrationsFolder: MIGRATIONS });
  } finally {
    await lock.query(`select pg_advisory_unlock(hashtext('pg-bus:migrate'))`).catch(() => undefined);
    lock.release();
  }
}
