/**
 * The API: `bun src/api.ts` (PORT, default 4024). Besides answering requests it sweeps every 15 s (leases that ran
 * out, deliveries past their deadline) and
 * runs retention once an hour (both safe with several API processes: retention takes an advisory lock, the sweep
 * skips rows another process holds). Only `bun run db:migrate` changes the database.
 */
import { cleanup } from "./cleanup";
import { config } from "./config";
import { assertMigrated, target } from "./db/client";
import { expireDue, reapTimedOut } from "./queue";
import { startServer } from "./server";

await assertMigrated();
startServer(config.port);
console.log(`[api] http://localhost:${config.port}  (ui /ui/, sdk socket /v1/connect, database ${target()})${config.adminToken ? "" : "  ADMIN_TOKEN not set: admin and UI off"}`);

setInterval(() => {
  reapTimedOut().catch((err) => console.error("[reap] failed:", err.message));
  expireDue().catch((err) => console.error("[expire] failed:", err.message));
}, 15_000);

const runCleanup = async () => {
  try {
    const r = await cleanup();
    if (!r.skipped && r.events) console.log(`[cleanup] removed ${r.events} events older than ${config.retentionDays} days`);
  } catch (err) {
    console.error("[cleanup] failed:", (err as Error).message);
  }
};
setTimeout(runCleanup, 60_000);
setInterval(runCleanup, 3600_000);
