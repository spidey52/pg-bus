// Runs before the test files: a throwaway DATABASE of this run's own on the same Postgres server as DATABASE_URL
// (pg_bus_test_<time>), migrated with the real migrations and dropped at the end. pg_bus itself is never touched.
// (No static import of src/: DATABASE_URL must point at the throwaway database before those modules load.)
import { afterAll, beforeAll } from "bun:test";
import { Client } from "pg";

const PREFIX = "pg_bus_test_";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL (in .env) must name a Postgres 18 server the tests may create a database on");
const real = new URL(process.env.DATABASE_URL);
const name = `${PREFIX}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const admin = new URL(real);
admin.pathname = "/postgres";
const test = new URL(real);
test.pathname = `/${name}`;
Object.assign(process.env, { DATABASE_URL: test.toString(), ADMIN_TOKEN: "test-admin-token", DB_POOL_MAX: "6", TIMEZONE: "UTC" });

async function onServer(sql: string) {
  const c = new Client({ connectionString: admin.toString() });
  await c.connect();
  try {
    return await c.query(sql);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  // databases a crashed run left behind, once they are over an hour old
  const old = await onServer(`select datname from pg_database where datname like '${PREFIX}%'`);
  for (const { datname } of old.rows as { datname: string }[]) {
    const born = parseInt(datname.slice(PREFIX.length).split("_")[0] ?? "", 36);
    if (Number.isFinite(born) && Date.now() - born > 3_600_000) await onServer(`drop database if exists "${datname}" with (force)`);
  }
  await onServer(`create database "${name}"`);
  const { reloadConfig } = await import("../src/config");
  reloadConfig();
  const { migrateDb } = await import("../src/db/client");
  await migrateDb();
});

afterAll(async () => {
  const { pool } = await import("../src/db/client");
  await pool.end().catch(() => undefined);
  await onServer(`drop database if exists "${name}" with (force)`);
});
