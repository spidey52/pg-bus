/** `bun run db:migrate`: the ONE place the database changes (src/db/migrations, Drizzle). The api and workers never migrate. */
import { migrateDb, pool, target } from "./client";

await migrateDb();
console.log("database up to date on", target());
await pool.end();
